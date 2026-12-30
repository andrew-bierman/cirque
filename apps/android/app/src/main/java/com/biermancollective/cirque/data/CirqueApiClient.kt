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
import com.biermancollective.cirque.model.TrackRecordResponse
import com.biermancollective.cirque.model.TravelCorridorResponse
import kotlinx.coroutines.CancellableContinuation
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
import kotlin.math.roundToInt

class CirqueApiException(
    val statusCode: Int? = null,
    message: String,
    cause: Throwable? = null,
    /** The API answered, but it has no real data to give. */
    val isDataUnavailable: Boolean = false,
) : IOException(message, cause)

/** Ranked rows, and the resorts missing from them because they have no current forecast. */
data class CompareAnswer(
    val items: List<CompareResortItem>,
    val unavailableSlugs: List<String> = emptyList(),
)

class CirqueApiClient(
    private val baseUrl: String = DEFAULT_BASE_URL,
    private val client: OkHttpClient = defaultHttpClient(),
) {
    companion object {
        const val DEFAULT_BASE_URL = "https://api.cirque.ski/v1"

        /** `cacheStatus` of the weather that older API versions invented during an outage. */
        const val INVENTED_FORECAST_STATUS = "fallback"
        private const val UNAVAILABLE_SLUGS_HEADER = "X-Cirque-Unavailable-Slugs"
        private const val MAX_ETAG_CACHE_ENTRIES = 128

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

    private val parsedBaseUrl by lazy(LazyThreadSafetyMode.PUBLICATION) {
        baseUrl.trimEnd('/').toHttpUrl()
    }

    /** The 503 body the API sends when it is up but a source it needs is not. */
    @Serializable
    private data class UnavailableBody(val error: String, val message: String)

    private class Answer(
        val body: String,
        val unavailableSlugs: List<String>,
        @Volatile var decoded: Any? = null,
    )

    private data class CachedConditionalAnswer(
        val etag: String,
        val answer: Answer,
    )

    private class InFlightRequest(
        val call: Call,
        val waiters: MutableList<CancellableContinuation<Answer>> = mutableListOf(),
        var settled: Boolean = false,
    )

    private val inFlightRequests = mutableMapOf<String, InFlightRequest>()

    private val etagCache = object : LinkedHashMap<String, CachedConditionalAnswer>(
        MAX_ETAG_CACHE_ENTRIES + 1,
        0.75f,
        true,
    ) {
        override fun removeEldestEntry(
            eldest: MutableMap.MutableEntry<String, CachedConditionalAnswer>?,
        ): Boolean = size > MAX_ETAG_CACHE_ENTRIES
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
        val answer = getAnswer(listOf("resorts"))
        return decodeAnswer(answer, "resorts") { body ->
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
        val answer = getAnswer(listOf("resorts", "search"), mapOf("q" to trimmed))
        return decodeAnswer(answer, "search") { body ->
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
        val answer = getAnswer(listOf("dashboard"), params)
        return decodeAnswer(answer, "dashboard") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchForecast(slug: String): ForecastResponse {
        val answer = getAnswer(listOf("resorts", slug, "forecast"))
        return decodeAnswer(answer, "forecast") { body -> realForecast(body) }
    }

    private fun realForecast(body: String): ForecastResponse {
        val forecast = json.decodeFromString<ForecastResponse>(body)
        if (forecast.provenance.cacheStatus == INVENTED_FORECAST_STATUS) {
            throw CirqueApiException(
                message = "Weather models could not be reached.",
                isDataUnavailable = true,
            )
        }
        return forecast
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
        val answer = getAnswer(listOf("forecast", "point"), params)
        return decodeAnswer(answer, "point forecast") { body -> realForecast(body) }
    }

    suspend fun fetchObservations(slug: String): ObservationsResponse {
        val answer = getAnswer(listOf("resorts", slug, "observations"))
        return decodeAnswer(answer, "observations") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchTravelCorridor(corridorId: String): TravelCorridorResponse {
        val answer = getAnswer(listOf("travel", "corridors", corridorId))
        return decodeAnswer(answer, "travel corridor") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchAccuracy(): AccuracyScorecard {
        val answer = getAnswer(listOf("accuracy"))
        return decodeAnswer(answer, "accuracy") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchLiveVerificationSummary(): LiveVerificationSummary {
        val answer = getAnswer(listOf("accuracy", "live-summary"))
        return decodeAnswer(answer, "live verification") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchAlerts(slug: String): AlertsResponse {
        val answer = getAnswer(listOf("resorts", slug, "alerts"))
        return decodeAnswer(answer, "alerts") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchTrackRecord(slug: String): TrackRecordResponse {
        val answer = getAnswer(listOf("resorts", slug, "track-record"))
        return decodeAnswer(answer, "track record") { body -> json.decodeFromString(body) }
    }

    suspend fun fetchCompare(slugs: List<String>? = null): CompareAnswer {
        val params = buildMap {
            if (!slugs.isNullOrEmpty()) {
                put("slugs", slugs.joinToString(","))
            }
        }
        val answer = getAnswer(listOf("compare"), params)
        val items = decodeAnswer<List<CompareResortItem>>(answer, "compare") { body ->
            when (firstNonWhitespaceChar(body)) {
                '[' -> json.decodeFromString<List<CompareResortItem>>(body)
                '{' -> json.decodeFromString<CompareItemsEnvelope>(body).items
                else -> throw CirqueApiException(
                    message = "Unexpected compare response format from Cirque API",
                )
            }
        }
        return CompareAnswer(items, answer.unavailableSlugs)
    }

    @Suppress("UNCHECKED_CAST")
    private suspend inline fun <reified T : Any> decodeAnswer(
        answer: Answer,
        endpoint: String,
        crossinline parser: (String) -> T,
    ): T {
        val cached = answer.decoded as? T
        if (cached != null) return cached
        val body = requireNonBlankBody(answer.body, endpoint)
        val parsed = decodeJson(endpoint) { parser(body) }
        answer.decoded = parsed
        return parsed
    }

    private suspend fun getAnswer(
        pathSegments: List<String>,
        queryParams: Map<String, String> = emptyMap(),
    ): Answer = withContext(Dispatchers.IO) {
        val urlBuilder = parsedBaseUrl.newBuilder()
        pathSegments.forEach { segment ->
            urlBuilder.addPathSegment(segment)
        }
        queryParams.forEach { (key, value) ->
            urlBuilder.addQueryParameter(key, value)
        }
        val url = urlBuilder.build()
        val cacheKey = url.toString()
        val cached = synchronized(etagCache) { etagCache[cacheKey] }

        suspendCancellableCoroutine { continuation ->
            var callToEnqueue: Call? = null
            val tracked = synchronized(inFlightRequests) {
                val existing = inFlightRequests[cacheKey]
                if (existing != null && !existing.settled && !existing.call.isCanceled()) {
                    existing.waiters.add(continuation)
                    existing
                } else {
                    val requestBuilder = Request.Builder()
                        .url(url)
                        .header("Accept", "application/json")
                        .get()
                    if (cached != null) {
                        requestBuilder.header("If-None-Match", cached.etag)
                    }
                    val call = client.newCall(requestBuilder.build())
                    val created = InFlightRequest(call = call)
                    created.waiters.add(continuation)
                    inFlightRequests[cacheKey] = created
                    callToEnqueue = call
                    created
                }
            }

            // Cancelling the final waiter synchronously cancels the shared OkHttp call before
            // coroutine cancellation returns, preserving immediate in-flight call abort semantics.
            continuation.invokeOnCancellation {
                var shouldCancel = false
                synchronized(inFlightRequests) {
                    tracked.waiters.remove(continuation)
                    if (!tracked.settled && tracked.waiters.isEmpty()) {
                        if (inFlightRequests[cacheKey] === tracked) {
                            inFlightRequests.remove(cacheKey)
                        }
                        shouldCancel = true
                    }
                }
                if (shouldCancel) {
                    tracked.call.cancel()
                }
            }

            val call = callToEnqueue
            if (call != null && !call.isCanceled()) {
                fun settle(outcome: Result<Answer>) {
                    val toResume = synchronized(inFlightRequests) {
                        if (tracked.settled) {
                            emptyList()
                        } else {
                            tracked.settled = true
                            if (inFlightRequests[cacheKey] === tracked) {
                                inFlightRequests.remove(cacheKey)
                            }
                            val snapshot = tracked.waiters.toList()
                            tracked.waiters.clear()
                            snapshot
                        }
                    }
                    toResume.forEach { waiter ->
                        if (waiter.isActive) {
                            waiter.resumeWith(outcome)
                        }
                    }
                }

                try {
                    call.enqueue(
                        object : Callback {
                            override fun onFailure(call: Call, e: IOException) {
                                settle(Result.failure(e))
                            }

                            override fun onResponse(call: Call, response: Response) {
                                // Settle the outcome inside `use`, but resume waiters only after
                                // the response is closed so callers never observe an open body.
                                val outcome: Result<Answer> = try {
                                    response.use { res ->
                                        if (res.code == 304 && cached != null) {
                                            val refreshedSlugsHeader = res.header(UNAVAILABLE_SLUGS_HEADER)
                                            val resolvedAnswer = if (refreshedSlugsHeader == null) {
                                                cached.answer
                                            } else {
                                                Answer(
                                                    body = cached.answer.body,
                                                    unavailableSlugs = parseUnavailableSlugs(refreshedSlugsHeader),
                                                    decoded = cached.answer.decoded,
                                                )
                                            }
                                            val nextEtag = res.header("ETag")
                                                ?.trim()
                                                ?.takeIf { it.isNotEmpty() }
                                                ?: cached.etag
                                            synchronized(etagCache) {
                                                etagCache[cacheKey] = CachedConditionalAnswer(nextEtag, resolvedAnswer)
                                            }
                                            Result.success(resolvedAnswer)
                                        } else if (!res.isSuccessful) {
                                            Result.failure(failureFor(res))
                                        } else {
                                            val answer = Answer(
                                                body = res.body?.string().orEmpty(),
                                                unavailableSlugs = parseUnavailableSlugs(
                                                    res.header(UNAVAILABLE_SLUGS_HEADER).orEmpty(),
                                                ),
                                            )
                                            val isNoStore = res.header("Cache-Control")
                                                ?.contains("no-store", ignoreCase = true) == true
                                            val etag = if (isNoStore) {
                                                null
                                            } else {
                                                res.header("ETag")
                                                    ?.trim()
                                                    ?.takeIf { it.isNotEmpty() }
                                            }
                                            synchronized(etagCache) {
                                                if (etag != null && answer.body.isNotBlank()) {
                                                    etagCache[cacheKey] = CachedConditionalAnswer(etag, answer)
                                                } else {
                                                    etagCache.remove(cacheKey)
                                                }
                                            }
                                            Result.success(answer)
                                        }
                                    }
                                } catch (t: Throwable) {
                                    Result.failure(t)
                                }
                                settle(outcome)
                            }
                        },
                    )
                } catch (t: Throwable) {
                    settle(Result.failure(t))
                }
            }
        }
    }

    private fun parseUnavailableSlugs(raw: String): List<String> {
        if (raw.isBlank()) return emptyList()
        return raw.split(",").mapNotNull { part -> part.trim().takeIf { it.isNotEmpty() } }
    }

    private fun failureFor(response: Response): CirqueApiException {
        // An error page from anything in between is not the API's answer, so its body stays unread.
        val reason = if (response.code == 503 && response.body?.contentType()?.subtype == "json") {
            runCatching {
                json.decodeFromString<UnavailableBody>(response.body?.string().orEmpty())
            }.getOrNull()
        } else {
            null
        }
        return CirqueApiException(
            statusCode = response.code,
            message = reason?.message ?: httpErrorMessage(response.code),
            isDataUnavailable = reason != null,
        )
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

    /** A forecast is large enough to drop frames if it is decoded on the main thread. */
    private suspend fun <T> decodeJson(endpoint: String, block: () -> T): T =
        withContext(Dispatchers.Default) {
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
}
