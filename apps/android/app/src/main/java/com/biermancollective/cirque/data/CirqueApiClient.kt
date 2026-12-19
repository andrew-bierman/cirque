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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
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
            .callTimeout(25, TimeUnit.SECONDS)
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
        val body = requireNonBlankBody(get(listOf("resorts")), "resorts")
        return decodeJson("resorts") {
            when (firstNonWhitespaceChar(body)) {
                '[' -> json.decodeFromString<List<Resort>>(body)
                '{' -> json.decodeFromString<ResortsEnvelope>(body).resorts
                else -> throw CirqueApiException(
                    message = "Unexpected resorts response format from Cirque API",
                )
            }
        }
    }

    suspend fun searchLocations(query: String): List<SearchLocationResult> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        val body = requireNonBlankBody(
            get(listOf("resorts", "search"), mapOf("q" to trimmed)),
            "search",
        )
        return decodeJson("search") {
            when (firstNonWhitespaceChar(body)) {
                '[' -> json.decodeFromString<List<SearchLocationResult>>(body)
                '{' -> {
                    val obj = json.parseToJsonElement(body) as? JsonObject
                        ?: throw CirqueApiException(
                            message = "Unexpected search response format from Cirque API",
                        )
                    when {
                        "results" in obj -> json.decodeFromString<SearchResultsEnvelope>(body).results
                        "items" in obj -> json.decodeFromString<SearchItemsEnvelope>(body).items
                        else -> throw CirqueApiException(
                            message = "Unexpected search response format from Cirque API",
                        )
                    }
                }
                else -> throw CirqueApiException(
                    message = "Unexpected search response format from Cirque API",
                )
            }
        }
    }

    suspend fun fetchDashboard(slugs: List<String>? = null, limit: Int = 100): DashboardResponse {
        val params = buildMap {
            put("limit", limit.toString())
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        val body = requireNonBlankBody(get(listOf("dashboard"), params), "dashboard")
        return decodeJson("dashboard") { json.decodeFromString(body) }
    }

    suspend fun fetchForecast(slug: String): ForecastResponse {
        val body = requireNonBlankBody(get(listOf("resorts", slug, "forecast")), "forecast")
        return decodeJson("forecast") { json.decodeFromString(body) }
    }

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
        val body = requireNonBlankBody(get(listOf("forecast", "point"), params), "point forecast")
        return decodeJson("point forecast") { json.decodeFromString(body) }
    }

    suspend fun fetchObservations(slug: String): ObservationsResponse {
        val body = requireNonBlankBody(get(listOf("resorts", slug, "observations")), "observations")
        return decodeJson("observations") { json.decodeFromString(body) }
    }

    suspend fun fetchTravelCorridor(corridorId: String): TravelCorridorResponse {
        val body = requireNonBlankBody(
            get(listOf("travel", "corridors", corridorId)),
            "travel corridor",
        )
        return decodeJson("travel corridor") { json.decodeFromString(body) }
    }

    suspend fun fetchAccuracy(): AccuracyScorecard {
        val body = requireNonBlankBody(get(listOf("accuracy")), "accuracy")
        return decodeJson("accuracy") { json.decodeFromString(body) }
    }

    suspend fun fetchLiveVerificationSummary(): LiveVerificationSummary {
        val body = requireNonBlankBody(
            get(listOf("accuracy", "live-summary")),
            "live verification",
        )
        return decodeJson("live verification") { json.decodeFromString(body) }
    }

    suspend fun fetchAlerts(slug: String): AlertsResponse {
        val body = requireNonBlankBody(get(listOf("resorts", slug, "alerts")), "alerts")
        return decodeJson("alerts") { json.decodeFromString(body) }
    }

    suspend fun fetchCompare(slugs: List<String>? = null): List<CompareResortItem> {
        val params = buildMap {
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        val body = requireNonBlankBody(get(listOf("compare"), params), "compare")
        return decodeJson("compare") {
            when (firstNonWhitespaceChar(body)) {
                '[' -> json.decodeFromString<List<CompareResortItem>>(body)
                '{' -> json.decodeFromString<CompareItemsEnvelope>(body).items
                else -> throw CirqueApiException(
                    message = "Unexpected compare response format from Cirque API",
                )
            }
        }
    }

    private suspend fun get(
        pathSegments: List<String>,
        queryParams: Map<String, String> = emptyMap(),
    ): String = withContext(Dispatchers.IO) {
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

        val call = client.newCall(request)
        suspendCancellableCoroutine { continuation ->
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
                                if (!res.isSuccessful) {
                                    if (continuation.isActive) {
                                        continuation.resumeWithException(
                                            CirqueApiException(
                                                statusCode = res.code,
                                                message = httpErrorMessage(res.code),
                                            ),
                                        )
                                    }
                                    return
                                }
                                val body = res.body?.string().orEmpty()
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

    private fun requireNonBlankBody(body: String, endpoint: String): String {
        if (body.isBlank()) {
            throw CirqueApiException(
                message = "Received an empty $endpoint response from Cirque API",
            )
        }
        return body
    }

    private fun firstNonWhitespaceChar(body: String): Char? =
        body.firstOrNull { !it.isWhitespace() }

    private fun httpErrorMessage(statusCode: Int): String = when (statusCode) {
        404 -> "Requested mountain data was not found (HTTP 404)"
        429 -> "Too many requests to Cirque API. Please try again shortly (HTTP 429)"
        in 500..599 -> "Cirque weather service is temporarily unavailable (HTTP $statusCode)"
        else -> "Cirque API request failed (HTTP $statusCode)"
    }

    private inline fun <T> decodeJson(endpoint: String, block: () -> T): T =
        try {
            block()
        } catch (e: CirqueApiException) {
            throw e
        } catch (e: SerializationException) {
            throw CirqueApiException(
                message = "Unable to parse $endpoint response from Cirque API",
                cause = e,
            )
        } catch (e: IllegalArgumentException) {
            throw CirqueApiException(
                message = "Unable to parse $endpoint response from Cirque API",
                cause = e,
            )
        }
}
