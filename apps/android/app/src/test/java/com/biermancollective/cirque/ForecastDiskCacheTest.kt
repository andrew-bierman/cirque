package com.biermancollective.cirque

import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ElevationBand
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastBands
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LiveModelVerification
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.Provenance
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.ResortBands
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.StormBriefing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.nio.file.Files

class ForecastDiskCacheTest {
    private lateinit var tempDir: File
    private var nowEpochMs: Long = 1_700_000_000_000L

    @Before
    fun setUp() {
        tempDir = Files.createTempDirectory("cirque-forecast-cache-test").toFile()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun missingKeysReturnNull() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })

        assertNull(cache.loadForecast("alta"))
        assertNull(cache.loadDashboard())
        assertNull(cache.loadResorts())
        assertNull(cache.loadLiveVerificationSummary())
    }

    @Test
    fun savesReadsAndOverwritesForecastPerSlug() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })
        val initial = sampleForecast(slug = "alta", snow24hMidP50 = 18.0)

        cache.saveForecast("alta", initial)

        val loaded = cache.loadForecast("alta")
        assertNotNull(loaded)
        assertEquals(nowEpochMs, loaded!!.cachedAtEpochMs)
        assertEquals("alta", loaded.data.resortSlug)
        assertEquals(18.0, loaded.data.bands.mid.snow24h.p50Cm, 0.001)
        assertNull(cache.loadForecast("snowbird"))

        nowEpochMs += 60_000L
        val updated = sampleForecast(slug = "alta", snow24hMidP50 = 31.5)
        cache.saveForecast("alta", updated)

        val reloaded = cache.loadForecast("alta")
        assertNotNull(reloaded)
        assertEquals(nowEpochMs, reloaded!!.cachedAtEpochMs)
        assertEquals(31.5, reloaded.data.bands.mid.snow24h.p50Cm, 0.001)
    }

    @Test
    fun savesAndReadsDashboardResortsAndLiveSummary() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })
        val dashboard = DashboardResponse(
            generatedAt = "2026-12-17T12:00:00Z",
            engineVersion = "3.0.0",
            mlModelVersion = "cirque-3.0",
            leaders = emptyList(),
            totalResortsTracked = 40,
            activeStormCount = 7,
            maxSnow7dCm = 62.0,
            topResortSlug = "alta",
            summaryHeadline = "Wasatch storm cycle peaks tonight.",
        )
        val resorts = listOf(
            Resort(
                slug = "alta",
                name = "Alta",
                region = "Wasatch",
                country = "US",
                timezone = "America/Denver",
                latitude = 40.588,
                longitude = -111.638,
                primaryAspect = "N",
                featured = true,
                bands = ResortBands(
                    base = ElevationBand(ElevationBandKey.BASE, "Base", 2600.0, 8530.0),
                    mid = ElevationBand(ElevationBandKey.MID, "Mid", 2950.0, 9678.0),
                    summit = ElevationBand(ElevationBandKey.SUMMIT, "Summit", 3370.0, 11056.0),
                ),
            ),
        )
        val summary = LiveVerificationSummary(
            sampleCount = 412,
            lastVerifiedAt = "2026-12-17T11:30:00Z",
            source = "D1 SNOTEL",
            models = listOf(
                LiveModelVerification(
                    modelId = "cirque-3.0",
                    displayName = "Cirque ML",
                    sampleCount = 412,
                    maeCm = 3.2,
                    crpsCm = 2.1,
                    coverage80pct = 0.814,
                    brier12in = 0.02,
                ),
            ),
        )

        cache.saveDashboard(dashboard)
        cache.saveResorts(resorts)
        cache.saveLiveVerificationSummary(summary)

        val loadedDashboard = cache.loadDashboard()
        assertNotNull(loadedDashboard)
        assertEquals(40, loadedDashboard!!.data.totalResortsTracked)
        assertEquals(nowEpochMs, loadedDashboard.cachedAtEpochMs)

        val loadedResorts = cache.loadResorts()
        assertNotNull(loadedResorts)
        assertEquals(1, loadedResorts!!.data.size)
        assertEquals("alta", loadedResorts.data.first().slug)

        val loadedSummary = cache.loadLiveVerificationSummary()
        assertNotNull(loadedSummary)
        assertEquals(412, loadedSummary!!.data.sampleCount)
        assertEquals("cirque-3.0", loadedSummary.data.models.first().modelId)
        assertEquals(0.814, loadedSummary.data.models.first().coverage80pct!!, 0.0001)
    }

    @Test
    fun recoversGracefullyFromCorruptedJsonFiles() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })
        cache.saveForecast("alta", sampleForecast(slug = "alta", snow24hMidP50 = 20.0))
        val forecastFile = File(tempDir, "forecast_alta.json")
        assertTrue(forecastFile.exists())

        forecastFile.writeText("{not-valid-json", Charsets.UTF_8)
        File(tempDir, "dashboard.json").writeText("corrupted", Charsets.UTF_8)
        File(tempDir, "live_verification_summary.json").writeText("[]", Charsets.UTF_8)
        File(tempDir, "resorts.json").writeText("{\"bad\":", Charsets.UTF_8)

        assertNull(cache.loadForecast("alta"))
        assertNull(cache.loadDashboard())
        assertNull(cache.loadLiveVerificationSummary())
        assertNull(cache.loadResorts())
    }

    @Test
    fun handlesConcurrentWritesWithoutTempFileCollision() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })
        val writerCount = 16
        val iterationsPerWriter = 10

        withContext(Dispatchers.Default) {
            (0 until writerCount).map { writerIndex ->
                async {
                    repeat(iterationsPerWriter) { step ->
                        val snowP50 = (writerIndex * 100 + step).toDouble()
                        cache.saveForecast("alta", sampleForecast(slug = "alta", snow24hMidP50 = snowP50))
                    }
                }
            }.awaitAll()
        }

        val loaded = cache.loadForecast("alta")
        assertNotNull(loaded)
        assertEquals("alta", loaded!!.data.resortSlug)
        val leftoverTempFiles = tempDir.listFiles().orEmpty().filter { it.name.endsWith(".tmp") }
        assertTrue(
            "Expected no leftover .tmp files, found: $leftoverTempFiles",
            leftoverTempFiles.isEmpty(),
        )
    }

    @Test
    fun sanitisesKeysSoHostileSlugsStayInsideTheCacheDir() = runTest {
        // Nested so that even a successful "../.." escape would still land inside tempDir.
        val cacheDir = File(tempDir, "outer/inner/cache")
        val cache = ForecastDiskCache(cacheDir = cacheDir, clock = { nowEpochMs })

        cache.saveForecast("../x y", sampleForecast(slug = "relative", snow24hMidP50 = 11.0))
        cache.saveForecast("/../../escape", sampleForecast(slug = "absolute", snow24hMidP50 = 12.0))

        val writtenFiles = tempDir.walkTopDown().filter { it.isFile }.toList()
        assertEquals(
            setOf("forecast_.._x_y.json", "forecast__.._.._escape.json"),
            writtenFiles.map { it.name }.toSet(),
        )
        val canonicalCacheDir = cacheDir.canonicalFile
        for (file in writtenFiles) {
            assertEquals("Escaped the cache dir: $file", canonicalCacheDir, file.canonicalFile.parentFile)
        }

        assertEquals("relative", cache.loadForecast("../x y")?.data?.resortSlug)
        assertEquals("absolute", cache.loadForecast("/../../escape")?.data?.resortSlug)
        assertNull(cache.loadForecast("x y"))
    }

    @Test
    fun trimsKeysAndMapsUnsafeCharactersToUnderscores() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })

        cache.saveForecast("  alta  ", sampleForecast(slug = "alta", snow24hMidP50 = 20.0))
        assertTrue(File(tempDir, "forecast_alta.json").isFile)
        assertEquals(20.0, cache.loadForecast("alta")!!.data.bands.mid.snow24h.p50Cm, 0.001)

        cache.saveForecast("Jackson-Hole_2.0", sampleForecast(slug = "jackson", snow24hMidP50 = 21.0))
        assertTrue("Letters, digits, dot, dash and underscore are kept", File(tempDir, "forecast_Jackson-Hole_2.0.json").isFile)

        // Questionable: distinct keys that sanitise to the same name share one cache entry.
        cache.saveForecast("a/b", sampleForecast(slug = "slash", snow24hMidP50 = 22.0))
        assertEquals("slash", cache.loadForecast("a_b")?.data?.resortSlug)
        cache.saveForecast("a b", sampleForecast(slug = "space", snow24hMidP50 = 23.0))
        assertEquals("space", cache.loadForecast("a/b")?.data?.resortSlug)
    }

    @Test
    fun swallowsWriteFailuresAndLaterLoadsReturnNull() = runTest {
        // A regular file where the cache directory should be: mkdirs() and every write fail.
        val blocker = File(tempDir, "not-a-directory").apply { writeText("occupied", Charsets.UTF_8) }
        val cache = ForecastDiskCache(cacheDir = File(blocker, "cache"), clock = { nowEpochMs })

        cache.saveForecast("alta", sampleForecast(slug = "alta", snow24hMidP50 = 18.0))
        cache.saveResorts(emptyList())
        cache.saveLiveVerificationSummary(LiveVerificationSummary(sampleCount = 1, source = "d1"))

        assertNull(cache.loadForecast("alta"))
        assertNull(cache.loadResorts())
        assertNull(cache.loadLiveVerificationSummary())
        assertNull(cache.loadDashboard())
        assertTrue(blocker.isFile)
        assertEquals("occupied", blocker.readText(Charsets.UTF_8))
    }

    @Test
    fun createsTheCacheDirectoryLazilyOnFirstWrite() = runTest {
        val cacheDir = File(tempDir, "does/not/exist/yet")
        val cache = ForecastDiskCache(cacheDir = cacheDir, clock = { nowEpochMs })
        assertFalse("Constructing the cache must not touch the disk", cacheDir.exists())

        assertNull(cache.loadForecast("alta"))
        assertNull(cache.loadDashboard())
        assertFalse("Reads must not create the directory", cacheDir.exists())

        cache.saveForecast("alta", sampleForecast(slug = "alta", snow24hMidP50 = 18.0))
        assertTrue(cacheDir.isDirectory)
        val loaded = cache.loadForecast("alta")
        assertNotNull(loaded)
        assertEquals(nowEpochMs, loaded!!.cachedAtEpochMs)
        assertEquals(listOf("forecast_alta.json"), cacheDir.listFiles().orEmpty().map { it.name })
    }

    @Test
    fun servesRepeatedLoadsFromMemoryCacheAndDetectsExternalFileChanges() = runTest {
        val cache = ForecastDiskCache(cacheDir = tempDir, clock = { nowEpochMs })
        val forecast = sampleForecast(slug = "alta", snow24hMidP50 = 24.0)
        cache.saveForecast("alta", forecast)

        val firstLoad = cache.loadForecast("alta")
        val secondLoad = cache.loadForecast("alta")
        assertNotNull(firstLoad)
        assertTrue("Expected in-memory L1 cache reuse for unchanged disk file", firstLoad === secondLoad)

        // External overwrite on disk must invalidate the in-memory L1 entry cleanly.
        val externalFile = File(tempDir, "forecast_alta.json")
        externalFile.writeText("{corrupted-external-write", Charsets.UTF_8)
        assertNull(cache.loadForecast("alta"))

        // Directories masquerading as cache files must not match regular-file attributes.
        val dirFile = File(tempDir, "forecast_dirslug.json")
        assertTrue(dirFile.mkdirs())
        assertNull(cache.loadForecast("dirslug"))
    }

    private fun sampleForecast(slug: String, snow24hMidP50: Double): ForecastResponse {
        fun band(key: ElevationBandKey, elevM: Double, elevFt: Double, p50: Double) = BandForecast(
            band = key,
            elevationM = elevM,
            elevationFt = elevFt,
            snowOvernightCm = p50 * 0.5,
            snow24h = SnowRange(p10Cm = p50 * 0.7, p50Cm = p50, p90Cm = p50 * 1.4),
            snow48h = SnowRange(p10Cm = p50, p50Cm = p50 * 1.5, p90Cm = p50 * 2.0),
            snow7d = SnowRange(p10Cm = p50 * 1.8, p50Cm = p50 * 2.4, p90Cm = p50 * 3.1),
            currentTempC = -7.0,
            currentWindKph = 22.0,
            avgSlr24h = 14.0,
            snowQuality = SnowQuality.DRY_POWDER,
            powderScore = 8.5,
        )

        return ForecastResponse(
            resortSlug = slug,
            resortName = slug.replaceFirstChar { it.uppercase() },
            region = "Wasatch",
            timezone = "America/Denver",
            briefing = StormBriefing(
                headline = "Cold powder refreshes upper bowls.",
                powderDayAlert = true,
                bestWindow = "Morning",
                snowQualityNote = "14:1 dry powder.",
                windHoldRisk = "low",
                modelAgreementPct = 85.0,
            ),
            bands = ForecastBands(
                base = band(ElevationBandKey.BASE, 2600.0, 8530.0, snow24hMidP50 * 0.8),
                mid = band(ElevationBandKey.MID, 2950.0, 9678.0, snow24hMidP50),
                summit = band(ElevationBandKey.SUMMIT, 3370.0, 11056.0, snow24hMidP50 * 1.2),
            ),
            models = emptyList(),
            provenance = Provenance(
                generatedAt = "2026-12-17T12:00:00Z",
                engineVersion = "3.0.0",
                mlModelVersion = "cirque-3.0",
                modelsUsed = listOf("cirque_ensemble"),
                dataSources = listOf("HRRR", "SNOTEL"),
                cacheStatus = "live",
            ),
        )
    }
}
