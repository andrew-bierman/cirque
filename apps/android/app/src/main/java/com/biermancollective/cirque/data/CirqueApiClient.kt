package com.biermancollective.cirque.data

import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.TravelCorridorResponse
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.roundToInt

class CirqueApiException(
    val statusCode: Int? = null,
    message: String,
    cause: Throwable? = null,
) : IOException(message, cause)

class CirqueApiClient(
    private val baseUrl: String = DEFAULT_BASE_URL,
    private val client: OkHttpClient = defaultHttpClient(),
) {
    companion object {
        const val DEFAULT_BASE_URL = "https://api.cirque.ski/v1"

        val json = Json {
            ignoreUnknownKeys = true
            isLenient = true
            coerceInputValues = true
        }

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    @Serializable
    private data class ResortsEnvelope(val resorts: List<Resort>)

    @Serializable
    private data class SearchResultsEnvelope(val results: List<SearchLocationResult>)

    @Serializable
    private data class SearchItemsEnvelope(val items: List<SearchLocationResult>)

    @Serializable
    private data class CompareItemsEnvelope(val items: List<CompareResortItem>)

    suspend fun fetchResorts(): List<Resort> {
        val body = get("resorts")
        return decodeArrayOrObject(
            body = body,
            context = "resorts",
            decodeObject = { obj ->
                json.decodeFromJsonElement<ResortsEnvelope>(obj).resorts
            },
        )
    }

    suspend fun searchLocations(query: String): List<SearchLocationResult> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        val body = get("resorts", "search", queryParams = mapOf("q" to trimmed))
        return decodeArrayOrObject(
            body = body,
            context = "search results",
            decodeObject = { obj ->
                when {
                    "results" in obj -> json.decodeFromJsonElement<SearchResultsEnvelope>(obj).results
                    "items" in obj -> json.decodeFromJsonElement<SearchItemsEnvelope>(obj).items
                    else -> throw CirqueApiException(
                        message = "Unexpected search response shape: missing results/items key",
                    )
                }
            },
        )
    }

    suspend fun fetchDashboard(slugs: List<String>? = null, limit: Int = 100): DashboardResponse {
        val params = buildMap {
            put("limit", limit.toString())
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        return decodeJson(get("dashboard", queryParams = params), context = "dashboard")
    }

    suspend fun fetchForecast(slug: String): ForecastResponse =
        decodeJson(get("resorts", slug, "forecast"), context = "forecast")

    suspend fun fetchPointForecast(location: SearchLocationResult): ForecastResponse {
        val params = mapOf(
            "lat" to location.latitude.toString(),
            "lon" to location.longitude.toString(),
            "elevationM" to location.elevationM.roundToInt().toString(),
            "name" to location.name,
            "region" to location.region,
            "country" to location.country,
            "timezone" to location.timezone,
        )
        return decodeJson(get("forecast", "point", queryParams = params), context = "point forecast")
    }

    suspend fun fetchObservations(slug: String): ObservationsResponse =
        decodeJson(get("resorts", slug, "observations"), context = "observations")

    suspend fun fetchTravelCorridor(corridorId: String): TravelCorridorResponse =
        decodeJson(get("travel", "corridors", corridorId), context = "travel corridor")

    suspend fun fetchAccuracy(): AccuracyScorecard =
        decodeJson(get("accuracy"), context = "accuracy")

    suspend fun fetchLiveVerificationSummary(): LiveVerificationSummary =
        decodeJson(get("accuracy", "live-summary"), context = "live verification summary")

    suspend fun fetchAlerts(slug: String): AlertsResponse =
        decodeJson(get("resorts", slug, "alerts"), context = "alerts")

    suspend fun fetchCompare(slugs: List<String>? = null): List<CompareResortItem> {
        val params = buildMap {
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        val body = get("compare", queryParams = params)
        return decodeArrayOrObject(
            body = body,
            context = "compare",
            decodeObject = { obj ->
                json.decodeFromJsonElement<CompareItemsEnvelope>(obj).items
            },
        )
    }

    private inline fun <reified T> decodeJson(body: String, context: String): T =
        try {
            json.decodeFromString<T>(body)
        } catch (e: SerializationException) {
            throw CirqueApiException(
                message = "Invalid Cirque API $context payload: ${e.message}",
                cause = e,
            )
        } catch (e: IllegalArgumentException) {
            throw CirqueApiException(
                message = "Invalid Cirque API $context payload: ${e.message}",
                cause = e,
            )
        }

    private inline fun <reified T> decodeArrayOrObject(
        body: String,
        context: String,
        decodeObject: (JsonObject) -> List<T>,
    ): List<T> =
        try {
            when (val element: JsonElement = json.parseToJsonElement(body)) {
                is JsonArray -> json.decodeFromJsonElement<List<T>>(element)
                is JsonObject -> decodeObject(element)
                else -> throw CirqueApiException(
                    message = "Unexpected JSON root for $context",
                )
            }
        } catch (e: CirqueApiException) {
            throw e
        } catch (e: SerializationException) {
            throw CirqueApiException(
                message = "Invalid Cirque API $context payload: ${e.message}",
                cause = e,
            )
        } catch (e: IllegalArgumentException) {
            throw CirqueApiException(
                message = "Invalid Cirque API $context payload: ${e.message}",
                cause = e,
            )
        }

    private suspend fun get(
        vararg pathSegments: String,
        queryParams: Map<String, String> = emptyMap(),
    ): String {
        val urlBuilder = baseUrl.trimEnd('/').toHttpUrl().newBuilder()
        pathSegments.forEach { segment ->
            urlBuilder.addPathSegment(segment)
        }
        queryParams.forEach { (key, value) ->
            urlBuilder.addQueryParameter(key, value)
        }
        val request = Request.Builder()
            .url(urlBuilder.build())
            .header("Accept", "application/json")
            .get()
            .build()

        return suspendCancellableCoroutine { continuation ->
            val call = client.newCall(request)
            continuation.invokeOnCancellation {
                call.cancel()
            }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (continuation.isActive) {
                            continuation.resumeWithException(e)
                        }
                    }

                    override fun onResponse(call: Call, response: Response) {
                        try {
                            response.use { res ->
                                val body = res.body?.string().orEmpty()
                                if (!res.isSuccessful) {
                                    if (continuation.isActive) {
                                        continuation.resumeWithException(
                                            CirqueApiException(
                                                statusCode = res.code,
                                                message = "Cirque API HTTP ${res.code}: ${body.take(256)}",
                                            ),
                                        )
                                    }
                                    return
                                }
                                if (continuation.isActive) {
                                    continuation.resume(body)
                                }
                            }
                        } catch (t: Throwable) {
                            if (continuation.isActive) {
                                continuation.resumeWithException(t)
                            }
                        }
                    }
                },
            )
        }
    }
}
