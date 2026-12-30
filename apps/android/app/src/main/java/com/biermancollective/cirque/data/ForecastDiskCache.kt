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
import java.nio.file.attribute.BasicFileAttributes
import java.util.concurrent.TimeUnit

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

    companion object {
        private const val MAX_MEMORY_ENTRIES = 64

        private fun isSafeKeyChar(ch: Char): Boolean =
            ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '.' || ch == '_' || ch == '-'
    }

    private data class MemoryEntry(
        val entry: CachedEntry<*>,
        val fileLength: Long,
        val lastModifiedNanos: Long,
    )

    private val memoryCache = object : LinkedHashMap<String, MemoryEntry>(
        MAX_MEMORY_ENTRIES + 1,
        0.75f,
        true,
    ) {
        override fun removeEldestEntry(
            eldest: MutableMap.MutableEntry<String, MemoryEntry>?,
        ): Boolean = size > MAX_MEMORY_ENTRIES
    }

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
                val entry = CachedEntry(data = value, cachedAtEpochMs = clock())
                val payload = json.encodeToString(entry)
                writeTextAtomically(targetFile, payload)
                val sig = fileSignature(targetFile)
                synchronized(memoryCache) {
                    if (sig != null) {
                        memoryCache[targetFile.name] = MemoryEntry(entry, sig.first, sig.second)
                    } else {
                        memoryCache.remove(targetFile.name)
                    }
                }
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend inline fun <reified T> readEntry(targetFile: File): CachedEntry<T>? =
        withContext(ioDispatcher) {
            val sig = fileSignature(targetFile)
            if (sig == null) {
                synchronized(memoryCache) { memoryCache.remove(targetFile.name) }
                return@withContext null
            }
            val cached = synchronized(memoryCache) { memoryCache[targetFile.name] }
            if (cached != null && cached.fileLength == sig.first && cached.lastModifiedNanos == sig.second) {
                val typed = cached.entry as? CachedEntry<T>
                if (typed != null) {
                    return@withContext typed
                }
            }

            val decoded = readTextSafely(targetFile)?.let { raw ->
                runCatching {
                    json.decodeFromString<CachedEntry<T>>(raw)
                }.getOrNull()
            }
            synchronized(memoryCache) {
                if (decoded != null) {
                    val afterSig = fileSignature(targetFile) ?: sig
                    memoryCache[targetFile.name] = MemoryEntry(decoded, afterSig.first, afterSig.second)
                } else {
                    memoryCache.remove(targetFile.name)
                }
            }
            decoded
        }

    private fun fileSignature(targetFile: File): Pair<Long, Long>? = runCatching {
        val attrs = Files.readAttributes(targetFile.toPath(), BasicFileAttributes::class.java)
        if (!attrs.isRegularFile) return@runCatching null
        attrs.size() to attrs.lastModifiedTime().to(TimeUnit.NANOSECONDS)
    }.getOrNull()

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

    private fun sanitizeKey(raw: String): String {
        val trimmed = raw.trim()
        var firstUnsafe = -1
        for (i in trimmed.indices) {
            if (!isSafeKeyChar(trimmed[i])) {
                firstUnsafe = i
                break
            }
        }
        if (firstUnsafe == -1) return trimmed
        val out = StringBuilder(trimmed.length)
        out.append(trimmed, 0, firstUnsafe)
        for (i in firstUnsafe until trimmed.length) {
            val ch = trimmed[i]
            out.append(if (isSafeKeyChar(ch)) ch else '_')
        }
        return out.toString()
    }
}
