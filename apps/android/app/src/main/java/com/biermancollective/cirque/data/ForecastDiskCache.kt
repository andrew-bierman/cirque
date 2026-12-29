package com.biermancollective.cirque.data

import android.content.Context
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.Resort
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

@Serializable
data class CachedEntry<T>(
    val data: T,
    val cachedAtEpochMs: Long,
)

class ForecastDiskCache(
    private val cacheDir: File,
    private val json: Json = CirqueApiClient.json,
    private val clock: () -> Long = System::currentTimeMillis,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    constructor(context: Context) : this(File(context.cacheDir, "cirque_offline_cache"))

    suspend fun saveForecast(slug: String, forecast: ForecastResponse) {
        val safeSlug = sanitizeKey(slug)
        writeEntry(File(cacheDir, "forecast_$safeSlug.json"), forecast)
    }

    suspend fun loadForecast(slug: String): CachedEntry<ForecastResponse>? {
        val safeSlug = sanitizeKey(slug)
        return readEntry<ForecastResponse>(File(cacheDir, "forecast_$safeSlug.json"))
            // Earlier app versions saved the invented weather the API sent during an outage.
            ?.takeUnless { it.data.provenance.cacheStatus == CirqueApiClient.INVENTED_FORECAST_STATUS }
    }

    suspend fun saveDashboard(dashboard: DashboardResponse) {
        writeEntry(File(cacheDir, "dashboard.json"), dashboard)
    }

    suspend fun loadDashboard(): CachedEntry<DashboardResponse>? =
        readEntry(File(cacheDir, "dashboard.json"))

    suspend fun saveResorts(resorts: List<Resort>) {
        writeEntry(File(cacheDir, "resorts.json"), resorts)
    }

    suspend fun loadResorts(): CachedEntry<List<Resort>>? =
        readEntry(File(cacheDir, "resorts.json"))

    suspend fun saveLiveVerificationSummary(summary: LiveVerificationSummary) {
        writeEntry(File(cacheDir, "live_verification_summary.json"), summary)
    }

    suspend fun loadLiveVerificationSummary(): CachedEntry<LiveVerificationSummary>? =
        readEntry(File(cacheDir, "live_verification_summary.json"))

    private suspend inline fun <reified T> writeEntry(targetFile: File, value: T) {
        withContext(ioDispatcher) {
            runCatching {
                val payload = json.encodeToString(CachedEntry(data = value, cachedAtEpochMs = clock()))
                writeTextAtomically(targetFile, payload)
            }
        }
    }

    private suspend inline fun <reified T> readEntry(targetFile: File): CachedEntry<T>? =
        withContext(ioDispatcher) {
            readTextSafely(targetFile)?.let { raw ->
                runCatching {
                    json.decodeFromString<CachedEntry<T>>(raw)
                }.getOrNull()
            }
        }

    private fun writeTextAtomically(targetFile: File, payload: String) {
        val parentDir = targetFile.parentFile ?: cacheDir
        if (!parentDir.exists()) {
            parentDir.mkdirs()
        }
        val tempFile = File.createTempFile("${targetFile.name}.", ".tmp", parentDir)
        try {
            tempFile.writeText(payload, Charsets.UTF_8)
            try {
                Files.move(
                    tempFile.toPath(),
                    targetFile.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(
                    tempFile.toPath(),
                    targetFile.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                )
            }
        } finally {
            if (tempFile.exists()) {
                tempFile.delete()
            }
        }
    }

    private fun readTextSafely(targetFile: File): String? {
        if (!targetFile.exists() || !targetFile.isFile) {
            return null
        }
        return runCatching { targetFile.readText(Charsets.UTF_8) }.getOrNull()
    }

    private fun sanitizeKey(raw: String): String =
        raw.trim().replace(Regex("[^a-zA-Z0-9._-]"), "_")
}
