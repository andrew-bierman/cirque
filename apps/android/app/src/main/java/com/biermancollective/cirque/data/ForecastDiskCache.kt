package com.biermancollective.cirque.data

import android.content.Context
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.Resort
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File

@Serializable
data class CachedEntry<T>(
    val data: T,
    val cachedAtEpochMs: Long,
)

class ForecastDiskCache(
    private val cacheDir: File,
    private val json: Json = CirqueApiClient.json,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    constructor(context: Context) : this(File(context.cacheDir, "cirque_offline_cache"))

    fun saveForecast(slug: String, forecast: ForecastResponse) {
        val safeSlug = sanitizeKey(slug)
        writeEntry(File(cacheDir, "forecast_$safeSlug.json"), forecast)
    }

    fun loadForecast(slug: String): CachedEntry<ForecastResponse>? {
        val safeSlug = sanitizeKey(slug)
        return readEntry(File(cacheDir, "forecast_$safeSlug.json"))
    }

    fun saveDashboard(dashboard: DashboardResponse) {
        writeEntry(File(cacheDir, "dashboard.json"), dashboard)
    }

    fun loadDashboard(): CachedEntry<DashboardResponse>? =
        readEntry(File(cacheDir, "dashboard.json"))

    fun saveResorts(resorts: List<Resort>) {
        writeEntry(File(cacheDir, "resorts.json"), resorts)
    }

    fun loadResorts(): CachedEntry<List<Resort>>? =
        readEntry(File(cacheDir, "resorts.json"))

    fun saveLiveVerificationSummary(summary: LiveVerificationSummary) {
        writeEntry(File(cacheDir, "live_verification_summary.json"), summary)
    }

    fun loadLiveVerificationSummary(): CachedEntry<LiveVerificationSummary>? =
        readEntry(File(cacheDir, "live_verification_summary.json"))

    private inline fun <reified T> writeEntry(targetFile: File, value: T) {
        runCatching {
            if (!cacheDir.exists()) {
                cacheDir.mkdirs()
            }
            val payload = json.encodeToString(CachedEntry(data = value, cachedAtEpochMs = clock()))
            val tempFile = File(cacheDir, "${targetFile.name}.tmp")
            tempFile.writeText(payload, Charsets.UTF_8)
            if (targetFile.exists()) {
                targetFile.delete()
            }
            if (!tempFile.renameTo(targetFile)) {
                targetFile.writeText(payload, Charsets.UTF_8)
                tempFile.delete()
            }
        }
    }

    private inline fun <reified T> readEntry(targetFile: File): CachedEntry<T>? {
        if (!targetFile.exists() || !targetFile.isFile) {
            return null
        }
        return runCatching {
            json.decodeFromString<CachedEntry<T>>(targetFile.readText(Charsets.UTF_8))
        }.getOrNull()
    }

    private fun sanitizeKey(raw: String): String =
        raw.trim().replace(Regex("[^a-zA-Z0-9._-]"), "_")
}
