package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.AlertSeverity
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.LightningRisk
import com.biermancollective.cirque.model.TrailCondition
import com.biermancollective.cirque.model.TravelCorridorResponse
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ContractDecodingTest {
    private val json = CirqueApiClient.json

    @Test
    fun decodesResortAndSearchContracts() {
        val resortJson = """
            {
              "slug": "alta",
              "name": "Alta",
              "region": "Wasatch",
              "country": "US",
              "timezone": "America/Denver",
              "latitude": 40.588,
              "longitude": -111.638,
              "primaryAspect": "N",
              "featured": true,
              "bands": {
                "base": { "key": "base", "label": "Base", "elevationM": 2600, "elevationFt": 8530 },
                "mid": { "key": "mid", "label": "Mid", "elevationM": 2950, "elevationFt": 9678 },
                "summit": { "key": "summit", "label": "Summit", "elevationM": 3370, "elevationFt": 11056 }
              },
              "stations": [
                { "network": "SNOTEL", "stationId": "766", "name": "Snowbird", "elevationM": 2938, "latitude": 40.56, "longitude": -111.66 }
              ]
            }
        """.trimIndent()

        val resort = json.decodeFromString<Resort>(resortJson)
        assertEquals("alta", resort.slug)
        assertEquals(3370.0, resort.bands.summit.elevationM, 0.01)
        assertEquals(1, resort.stations.size)

        val searchJson = """
            {
              "name": "Mount Hood",
              "region": "Oregon",
              "country": "US",
              "latitude": 45.373,
              "longitude": -121.696,
              "elevationM": 3429,
              "timezone": "America/Los_Angeles",
              "isCurated": false
            }
        """.trimIndent()

        val search = json.decodeFromString<SearchLocationResult>(searchJson)
        assertNull(search.slug)
        assertEquals("Mount Hood", search.name)
    }

    @Test
    fun decodesForecastResponseContract() {
        val bandJson = """
            {
              "band": "mid",
              "elevationM": 2950,
              "elevationFt": 9678,
              "snowOvernightCm": 12.0,
              "snow24h": { "p10Cm": 15.0, "p50Cm": 22.0, "p90Cm": 31.0 },
              "snow48h": { "p10Cm": 20.0, "p50Cm": 30.0, "p90Cm": 42.0 },
              "snow7d": { "p10Cm": 35.0, "p50Cm": 50.0, "p90Cm": 70.0 },
              "currentTempC": -6.5,
              "currentWindKph": 24.0,
              "avgSlr24h": 14.5,
              "snowQuality": "dry_powder",
              "powderScore": 8.7,
              "hourly": [],
              "daily": [
                {
                  "date": "2026-01-15",
                  "dayName": "Thu",
                  "snow": { "p10Cm": 15.0, "p50Cm": 22.0, "p90Cm": 31.0 },
                  "overnightSnowCm": 12.0,
                  "daytimeSnowCm": 10.0,
                  "precipMm": 16.0,
                  "tempMinC": -11.0,
                  "tempMaxC": -4.0,
                  "windMaxKph": 32.0,
                  "gustMaxKph": 48.0,
                  "avgSlr": 14.5,
                  "snowLineMinM": 1900.0,
                  "snowLineMaxM": 2200.0,
                  "snowQuality": "dry_powder",
                  "confidencePct": 82.0,
                  "powderScore": 8.7,
                  "summary": "Cold, dry powder through afternoon."
                }
              ]
            }
        """.trimIndent()

        val forecastJson = """
            {
              "resortSlug": "alta",
              "resortName": "Alta",
              "region": "Wasatch",
              "timezone": "America/Denver",
              "briefing": {
                "headline": "Deep Wasatch powder cycle arrives overnight.",
                "powderDayAlert": true,
                "bestWindow": "Thu morning",
                "snowQualityNote": "Light 14:1 dry powder.",
                "windHoldRisk": "low",
                "modelAgreementPct": 84.0
              },
              "bands": {
                "base": ${bandJson.replace("\"mid\"", "\"base\"")},
                "mid": $bandJson,
                "summit": ${bandJson.replace("\"mid\"", "\"summit\"")}
              },
              "models": [
                {
                  "modelId": "cirque_ensemble",
                  "displayName": "Cirque ML",
                  "provider": "Cirque",
                  "resolutionKm": 3.0,
                  "weight": 0.55,
                  "snow24hCm": 22.0,
                  "snow48hCm": 30.0,
                  "snow7dCm": 50.0,
                  "initializedAt": "2026-01-15T00:00:00Z"
                }
              ],
              "provenance": {
                "generatedAt": "2026-01-15T01:00:00Z",
                "engineVersion": "3.0.0",
                "mlModelVersion": "cirque-3.0",
                "modelsUsed": ["cirque_ensemble"],
                "dataSources": ["HRRR", "SNOTEL"],
                "cacheStatus": "live"
              }
            }
        """.trimIndent()

        val forecast = json.decodeFromString<ForecastResponse>(forecastJson)
        assertEquals("alta", forecast.resortSlug)
        assertEquals(SnowQuality.DRY_POWDER, forecast.bands.forKey(ElevationBandKey.MID).snowQuality)
        assertEquals(22.0, forecast.bands.mid.snow24h.p50Cm, 0.01)
        assertTrue(forecast.briefing.powderDayAlert)
    }

    @Test
    fun decodesObservationsAndAccuracyContracts() {
        val obsJson = """
            {
              "resortSlug": "alta",
              "resortName": "Alta",
              "stations": [
                {
                  "stationId": "766",
                  "stationName": "Snowbird",
                  "network": "SNOTEL",
                  "elevationM": 2938,
                  "observedAt": "2026-01-15T12:00:00Z",
                  "snowDepthCm": 190.5,
                  "sweMm": 412.0,
                  "snow24hCm": 17.8,
                  "snow72hCm": 38.1,
                  "tempC": -7.2
                }
              ],
              "updatedAt": "2026-01-15T12:05:00Z"
            }
        """.trimIndent()

        val obs = json.decodeFromString<ObservationsResponse>(obsJson)
        assertEquals(17.8, obs.stations.first().snow24hCm, 0.01)

        val liveJson = """
            {
              "sampleCount": 142,
              "lastVerifiedAt": "2026-01-15T10:00:00Z",
              "source": "d1",
              "models": [
                {
                  "modelId": "cirque-3.0",
                  "displayName": "Cirque 3.0",
                  "sampleCount": 142,
                  "maeCm": 3.4,
                  "crpsCm": 2.1,
                  "coverage80pct": 0.81,
                  "brier12in": 0.09
                }
              ]
            }
        """.trimIndent()

        val live = json.decodeFromString<LiveVerificationSummary>(liveJson)
        assertEquals("d1", live.source)
        assertEquals(142, live.sampleCount)

        val accuracyJson = """
            {
              "benchmarkName": "SNOTEL Holdout",
              "powderBenchCompatible": true,
              "evaluationPeriod": "2025-2026",
              "referenceStation": "Snowbird SNOTEL",
              "region": "CONUS",
              "updatedAt": "2026-01-15T00:00:00Z",
              "models": [],
              "horizons": [
                {
                  "horizonHours": 24,
                  "cirqueMaeCm": 3.8,
                  "rawNwpMaeCm": 6.2,
                  "nwsMaeCm": 4.9,
                  "improvementPct": 38.7
                }
              ],
              "notes": []
            }
        """.trimIndent()

        val accuracy = json.decodeFromString<AccuracyScorecard>(accuracyJson)
        assertTrue(accuracy.powderBenchCompatible)
        assertEquals(24, accuracy.horizons.first().horizonHours)
    }

    @Test
    fun decodesTravelCorridorWithUnknownReason() {
        val travelJson = """
            {
              "corridor": { "id": "little-cottonwood-canyon", "name": "Little Cottonwood Canyon", "provider": "udot", "roadway": "SR-210" },
              "checkedAt": "2026-01-15T12:00:00Z",
              "road": { "status": "unknown", "observations": [], "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }, "reason": "no_qualified_keyless_feed" },
              "traction": { "status": "unknown", "publishedOrder": null, "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }, "reason": "no_qualified_keyless_feed" },
              "closure": { "status": "unknown", "events": [], "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }, "reason": "no_qualified_keyless_feed" },
              "alerts": { "status": "unknown", "items": [], "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }, "reason": "no_qualified_keyless_feed" }
            }
        """.trimIndent()

        val travel = json.decodeFromString<TravelCorridorResponse>(travelJson)
        assertEquals("no_qualified_keyless_feed", travel.road.reason)
        assertTrue(travel.traction.checkpoints.isEmpty())
    }

    @Test
    fun decodesCaltransTravelCorridorWithCheckpoints() {
        val travelJson = """
            {
              "corridor": {
                "id": "donner-pass-i80",
                "name": "I-80 Donner Summit (Kingvale–Donner Lake)",
                "provider": "caltrans",
                "roadway": "I-80"
              },
              "checkedAt": "2026-12-11T21:00:00.000Z",
              "road": {
                "status": "unknown",
                "observations": [],
                "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null },
                "reason": "not_covered_by_chain_control_feed"
              },
              "traction": {
                "status": "required",
                "publishedOrder": null,
                "scope": "sampled_checkpoints_only",
                "checkpoints": [
                  {
                    "id": "3-PLA-80-69.22-E-190",
                    "name": "Kingvale",
                    "direction": "East",
                    "milepost": 170.57,
                    "code": "R-2",
                    "updatedAt": "2026-12-11T20:59:00.000Z",
                    "statusChangedAt": "2026-12-10T18:00:00.000Z",
                    "fresh": true
                  },
                  {
                    "id": "3-PLA-80-69.01-W-202",
                    "name": "Kingvale",
                    "direction": "West",
                    "milepost": 170.37,
                    "code": "R-0",
                    "updatedAt": "2026-12-11T20:54:00.000Z",
                    "statusChangedAt": null,
                    "fresh": false
                  }
                ],
                "source": {
                  "url": "https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json",
                  "updatedAt": "2026-12-11T20:59:00.000Z"
                }
              },
              "closure": {
                "status": "unknown",
                "events": [],
                "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null },
                "reason": "not_covered_by_chain_control_feed"
              },
              "alerts": {
                "status": "unknown",
                "items": [],
                "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null },
                "reason": "not_covered_by_chain_control_feed"
              }
            }
        """.trimIndent()

        val travel = json.decodeFromString<TravelCorridorResponse>(travelJson)
        assertEquals("required", travel.traction.status)
        assertEquals("sampled_checkpoints_only", travel.traction.scope)
        assertEquals(2, travel.traction.checkpoints.size)

        val east = travel.traction.checkpoints[0]
        assertEquals("3-PLA-80-69.22-E-190", east.id)
        assertEquals("Kingvale", east.name)
        assertEquals("East", east.direction)
        assertEquals(170.57, east.milepost, 0.001)
        assertEquals("R-2", east.code)
        assertEquals("2026-12-11T20:59:00.000Z", east.updatedAt)
        assertEquals("2026-12-10T18:00:00.000Z", east.statusChangedAt)
        assertTrue(east.fresh)

        val west = travel.traction.checkpoints[1]
        assertEquals("West", west.direction)
        assertEquals("R-0", west.code)
        assertNull(west.statusChangedAt)
        assertFalse(west.fresh)
    }

    private fun loadSharedFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        val file = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate shared contract fixture $name from ${File(".").absolutePath}")
        return file.readText()
    }

    @Test
    fun decodesSharedContractFixtures() {
        val resorts = json.decodeFromString<List<Resort>>(loadSharedFixture("resorts.json"))
        assertTrue(resorts.isNotEmpty())
        assertTrue(resorts.any { it.slug == "alta" })

        val dashboard = json.decodeFromString<DashboardResponse>(loadSharedFixture("dashboard.json"))
        assertTrue(dashboard.totalResortsTracked > 0)

        val forecast = json.decodeFromString<ForecastResponse>(loadSharedFixture("forecast-alta.json"))
        assertEquals("alta", forecast.resortSlug)
        assertTrue(forecast.bands.mid.hourly.isNotEmpty())
        assertTrue(forecast.bands.mid.daily.isNotEmpty())

        val enriched = json.decodeFromString<ForecastResponse>(loadSharedFixture("forecast-alta-enriched.json"))
        assertEquals("alta", enriched.resortSlug)
        assertNotNull(enriched.bands.mid.hourlyHighlights)
        assertTrue((enriched.bands.mid.hourlyHighlights?.total7dSnowCm ?: -1.0) >= 0.0)

        val scorecard = json.decodeFromString<AccuracyScorecard>(loadSharedFixture("accuracy-scorecard.json"))
        assertTrue(scorecard.models.isNotEmpty())

        val liveSummary = json.decodeFromString<LiveVerificationSummary>(
            loadSharedFixture("live-verification-summary.json"),
        )
        assertTrue(liveSummary.sampleCount >= 0)

        val donner = json.decodeFromString<TravelCorridorResponse>(
            loadSharedFixture("travel-corridor-donner.json"),
        )
        assertEquals("donner-pass-i80", donner.corridor.id)
        assertTrue(donner.traction.checkpoints.isNotEmpty())

        val lcc = json.decodeFromString<TravelCorridorResponse>(
            loadSharedFixture("travel-corridor-lcc.json"),
        )
        assertEquals("little-cottonwood-canyon", lcc.corridor.id)
    }

    @Test
    fun coercesUnknownEnumsToSafeDefaults() {
        val bandJson = """
            {
              "band": "mid",
              "elevationM": 2800.0,
              "elevationFt": 9186.0,
              "snowOvernightCm": 0.0,
              "snow24h": { "p10Cm": 0.0, "p50Cm": 0.0, "p90Cm": 0.0 },
              "snow48h": { "p10Cm": 0.0, "p50Cm": 0.0, "p90Cm": 0.0 },
              "snow7d": { "p10Cm": 0.0, "p50Cm": 0.0, "p90Cm": 0.0 },
              "currentTempC": 14.5,
              "currentWindKph": 18.0,
              "avgSlr24h": 0.0,
              "snowQuality": "future_snow_type",
              "powderScore": 0.0,
              "hourly": [],
              "daily": [],
              "summerMetrics": {
                "trailScore": 7.5,
                "lightningRisk": "extreme_future",
                "convectiveWindow": "13:00–17:00 MDT",
                "trailCondition": "Future Glacier",
                "precip24hMm": 1.0,
                "peakGust24hKph": 25.0
              }
            }
        """.trimIndent()
        val band = json.decodeFromString<com.biermancollective.cirque.model.BandForecast>(bandJson)
        assertEquals(SnowQuality.DRY, band.snowQuality)
        assertNotNull(band.summerMetrics)
        assertEquals(LightningRisk.LOW, band.summerMetrics!!.lightningRisk)
        assertEquals(TrailCondition.DRY_ALPINE, band.summerMetrics!!.trailCondition)

        val alertsJson = """
            {
              "resortSlug": "alta",
              "resortName": "Alta",
              "alerts": [
                {
                  "id": "a1",
                  "event": "Future Advisory",
                  "severity": "catastrophic_future",
                  "headline": "Headline",
                  "description": "Desc",
                  "startsAt": "2026-12-19T12:00:00Z",
                  "expiresAt": "2026-12-20T12:00:00Z",
                  "source": "NWS"
                }
              ],
              "updatedAt": "2026-12-19T12:00:00Z"
            }
        """.trimIndent()
        val alerts = json.decodeFromString<AlertsResponse>(alertsJson)
        assertEquals(AlertSeverity.UNKNOWN, alerts.alerts.single().severity)
    }

    @Test
    fun decodesAlertsResponseAndSummerMetrics() {
        val alertsJson = """
            {
              "resortSlug": "alta",
              "resortName": "Alta",
              "alerts": [
                {
                  "id": "urn:oid:2.49.0.1.840.0.123",
                  "event": "Winter Storm Warning",
                  "severity": "severe",
                  "headline": "Heavy snow expected above 7000 ft",
                  "description": "Total snow accumulations of 14 to 22 inches.",
                  "startsAt": "2026-12-19T12:00:00Z",
                  "expiresAt": "2026-12-20T18:00:00Z",
                  "source": "NWS Salt Lake City"
                }
              ],
              "updatedAt": "2026-12-19T12:05:00Z"
            }
        """.trimIndent()
        val alerts = json.decodeFromString<AlertsResponse>(alertsJson)
        assertEquals("alta", alerts.resortSlug)
        assertEquals(1, alerts.alerts.size)
        assertEquals(AlertSeverity.SEVERE, alerts.alerts[0].severity)

        val summerBandJson = """
            {
              "band": "mid",
              "elevationM": 2800.0,
              "elevationFt": 9186.0,
              "snowOvernightCm": 0.0,
              "snow24h": { "p10Cm": 0.0, "p50Cm": 0.0, "p90Cm": 0.0 },
              "snow48h": { "p10Cm": 0.0, "p50Cm": 0.0, "p90Cm": 0.0 },
              "snow7d": { "p10Cm": 0.0, "p50Cm": 0.0, "p90Cm": 0.0 },
              "currentTempC": 14.5,
              "currentWindKph": 18.0,
              "avgSlr24h": 0.0,
              "snowQuality": "dry",
              "powderScore": 0.0,
              "hourly": [],
              "daily": [],
              "summerMetrics": {
                "trailScore": 8.4,
                "lightningRisk": "moderate",
                "convectiveWindow": "13:00–17:00 MDT",
                "trailCondition": "Dry Alpine",
                "precip24hMm": 2.4,
                "peakGust24hKph": 34.0
              }
            }
        """.trimIndent()
        val band = json.decodeFromString<com.biermancollective.cirque.model.BandForecast>(summerBandJson)
        assertNotNull(band.summerMetrics)
        assertEquals(8.4, band.summerMetrics!!.trailScore, 0.001)
        assertEquals(LightningRisk.MODERATE, band.summerMetrics!!.lightningRisk)
        assertEquals(TrailCondition.DRY_ALPINE, band.summerMetrics!!.trailCondition)
    }
}
