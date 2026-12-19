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
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit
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
        return runCatching { json.decodeFromString<List<Resort>>(body) }
            .getOrElse { json.decodeFromString<ResortsEnvelope>(body).resorts }
    }

    suspend fun searchLocations(query: String): List<SearchLocationResult> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        val body = get("resorts/search", mapOf("q" to trimmed))
        return runCatching { json.decodeFromString<List<SearchLocationResult>>(body) }
            .recoverCatching { json.decodeFromString<SearchResultsEnvelope>(body).results }
            .getOrElse { json.decodeFromString<SearchItemsEnvelope>(body).items }
    }

    suspend fun fetchDashboard(slugs: List<String>? = null, limit: Int = 100): DashboardResponse {
        val params = buildMap {
            put("limit", limit.toString())
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        return json.decodeFromString(get("dashboard", params))
    }

    suspend fun fetchForecast(slug: String): ForecastResponse =
        json.decodeFromString(get("resorts/$slug/forecast"))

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
        return json.decodeFromString(get("forecast/point", params))
    }

    suspend fun fetchObservations(slug: String): ObservationsResponse =
        json.decodeFromString(get("resorts/$slug/observations"))

    suspend fun fetchTravelCorridor(corridorId: String): TravelCorridorResponse =
        json.decodeFromString(get("travel/corridors/$corridorId"))

    suspend fun fetchAccuracy(): AccuracyScorecard =
        json.decodeFromString(get("accuracy"))

    suspend fun fetchLiveVerificationSummary(): LiveVerificationSummary =
        json.decodeFromString(get("accuracy/live-summary"))

    suspend fun fetchAlerts(slug: String): AlertsResponse =
        json.decodeFromString(get("resorts/$slug/alerts"))

    suspend fun fetchCompare(slugs: List<String>? = null): List<CompareResortItem> {
        val params = buildMap {
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        val body = get("compare", params)
        return runCatching { json.decodeFromString<List<CompareResortItem>>(body) }
            .getOrElse { json.decodeFromString<CompareItemsEnvelope>(body).items }
    }

    private suspend fun get(path: String, queryParams: Map<String, String> = emptyMap()): String =
        withContext(Dispatchers.IO) {
            val urlBuilder = "${baseUrl.trimEnd('/')}/$path".toHttpUrl().newBuilder()
            queryParams.forEach { (key, value) ->
                urlBuilder.addQueryParameter(key, value)
            }
            val request = Request.Builder()
                .url(urlBuilder.build())
                .header("Accept", "application/json")
                .get()
                .build()

            client.newCall(request).execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    throw CirqueApiException(
                        statusCode = response.code,
                        message = "Cirque API HTTP ${response.code}: ${body.take(256)}",
                    )
                }
                body
            }
        }
}
