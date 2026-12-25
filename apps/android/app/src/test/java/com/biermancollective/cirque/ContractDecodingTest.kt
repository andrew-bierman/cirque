package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.HourlyHighlights
import com.biermancollective.cirque.model.HourlyPoint
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.SnotelObservation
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
        assertEquals(32, resorts.size)
        val alta = resorts.first { it.slug == "alta" }
        assertTrue(alta.featured)
        assertEquals("SLC/106,166", alta.nwsGridId)
        assertEquals(340.0, alta.bands.mid.aspectDeg!!, 0.001)
        assertEquals(24.0, alta.bands.mid.slopeDeg!!, 0.001)
        assertEquals(listOf("1308:UT:SNTL", "766:UT:SNTL"), alta.stations.map { it.stationId })
        // Non-US resorts omit the optional NWS grid id and have no SNOTEL stations.
        val whistler = resorts.first { it.slug == "whistler-blackcomb" }
        assertNull(whistler.nwsGridId)
        assertTrue(whistler.stations.isEmpty())
        assertFalse(resorts.first { it.slug == "solitude" }.featured)

        val dashboard = json.decodeFromString<DashboardResponse>(loadSharedFixture("dashboard.json"))
        assertEquals(42, dashboard.totalResortsTracked)
        assertEquals(6, dashboard.activeStormCount)
        assertEquals("alta", dashboard.topResortSlug)
        assertEquals(SnowQuality.BLOWER, dashboard.leaders.single().snowQuality)
        assertEquals(18.2, dashboard.leaders.single().snow24h.p50Cm, 0.001)

        val forecast = json.decodeFromString<ForecastResponse>(loadSharedFixture("forecast-alta.json"))
        assertEquals("alta", forecast.resortSlug)
        assertTrue(forecast.bands.mid.hourly.isNotEmpty())
        assertTrue(forecast.bands.mid.daily.isNotEmpty())

        val enriched = json.decodeFromString<ForecastResponse>(loadSharedFixture("forecast-alta-enriched.json"))
        assertEquals("alta", enriched.resortSlug)
        val highlights = enriched.bands.mid.hourlyHighlights
        assertNotNull(highlights)
        assertEquals(51.0, highlights!!.total7dSnowCm, 0.001)
        assertEquals(34.6, highlights.total72hSnowCm, 0.001)
        assertEquals(3.2, highlights.peakSnowHour!!.snowfallCm, 0.001)
        assertEquals(39.0, highlights.peakGustHour!!.windGustKph, 0.001)
        assertEquals(1520.0, highlights.minSnowLineM!!, 0.001)
        assertEquals(
            "Little Cottonwood NW flow enhances dendritic snowfall at Collins Mid.",
            enriched.bands.mid.microclimateNote,
        )
        // Only the mid band is enriched in the fixture; the optional fields stay null elsewhere.
        assertNull(enriched.bands.base.hourlyHighlights)
        assertNull(enriched.bands.summit.microclimateNote)
        assertNull(enriched.bands.mid.summerMetrics)

        val scorecard = json.decodeFromString<AccuracyScorecard>(loadSharedFixture("accuracy-scorecard.json"))
        assertEquals(5, scorecard.models.size)
        assertEquals(205, scorecard.models.first().sampleCount)
        assertEquals(listOf(24, 48, 72, 120), scorecard.horizons.map { it.horizonHours })
        assertEquals(2, scorecard.notes.size)

        val liveSummary = json.decodeFromString<LiveVerificationSummary>(
            loadSharedFixture("live-verification-summary.json"),
        )
        assertEquals(148, liveSummary.sampleCount)
        assertEquals("2026-12-10T06:00:00Z", liveSummary.lastVerifiedAt)
        assertEquals(0.81, liveSummary.models[0].coverage80pct!!, 0.0001)
        assertNull("Explicit null coverage must stay null", liveSummary.models[1].coverage80pct)
        assertTrue("Omitted optional arrays default to empty", liveSummary.regions.isEmpty())
        assertTrue(liveSummary.edgeModels.isEmpty())

        val donner = json.decodeFromString<TravelCorridorResponse>(
            loadSharedFixture("travel-corridor-donner.json"),
        )
        assertEquals("donner-pass-i80", donner.corridor.id)
        assertEquals("required", donner.traction.status)
        assertEquals("sampled_checkpoints_only", donner.traction.scope)
        assertEquals(1, donner.traction.checkpoints.size)
        assertTrue(donner.traction.checkpoints.first().fresh)
        assertEquals("2026-12-19T14:10:00.000Z", donner.traction.checkpoints.first().statusChangedAt)
        assertNull(donner.traction.publishedOrder)
        assertNull("Omitted reason stays null", donner.traction.reason)
        assertNull(donner.road.source.updatedAt)
        assertEquals("not_covered_by_chain_control_feed", donner.road.reason)

        val lcc = json.decodeFromString<TravelCorridorResponse>(
            loadSharedFixture("travel-corridor-lcc.json"),
        )
        assertEquals("little-cottonwood-canyon", lcc.corridor.id)
        assertEquals("reported", lcc.road.status)
        assertEquals(1, lcc.road.observations.size)
        assertEquals("reported", lcc.alerts.status)
        assertEquals(1, lcc.alerts.items.size)
        val lccObservation = lcc.road.observations.single()
        assertNull(lccObservation.weather)
        assertNull(lccObservation.restriction)
        assertEquals("2026-12-19T15:15:00.000Z", lccObservation.updatedAt)
        assertNull(lcc.road.reason)
        assertNull(lcc.traction.publishedOrder)
        assertNull(lcc.traction.scope)
        assertTrue("Omitted checkpoints default to empty", lcc.traction.checkpoints.isEmpty())
        assertEquals("no_active_traction_order_reported", lcc.traction.reason)
        assertEquals("no_active_closure_reported", lcc.closure.reason)
    }

    @Test
    fun coercesUnknownEnumsForwardCompatibly() {
        val unknownSummerJson = """
            {
              "trailScore": 6.5,
              "lightningRisk": "extreme_future_level",
              "convectiveWindow": "12:00–18:00 MDT",
              "trailCondition": "Glacial Ice",
              "precip24hMm": 5.0,
              "peakGust24hKph": 40.0
            }
        """.trimIndent()
        val summer = json.decodeFromString<com.biermancollective.cirque.model.SummerMetrics>(unknownSummerJson)
        assertEquals(LightningRisk.UNKNOWN, summer.lightningRisk)
        assertEquals(TrailCondition.UNKNOWN, summer.trailCondition)
        assertEquals("Unknown", summer.lightningRisk.label)
        assertEquals("Unknown", summer.trailCondition.label)

        val unknownAlertJson = """
            {
              "resortSlug": "alta",
              "resortName": "Alta",
              "alerts": [
                {
                  "id": "a-future",
                  "event": "Future Advisory",
                  "severity": "catastrophic_v2",
                  "headline": "Heads up",
                  "description": "Details",
                  "startsAt": "2026-12-19T12:00:00Z",
                  "expiresAt": "2026-12-20T12:00:00Z",
                  "source": "NWS"
                }
              ],
              "updatedAt": "2026-12-19T12:00:00Z"
            }
        """.trimIndent()
        val alerts = json.decodeFromString<AlertsResponse>(unknownAlertJson)
        assertEquals(AlertSeverity.UNKNOWN, alerts.alerts.first().severity)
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

    @Test
    fun decodesExplicitNullsForEveryNullableContractField() {
        // travel.ts: every `.nullable()` field sent as an explicit null.
        val travelJson = """
            {
              "corridor": { "id": "big-cottonwood-canyon", "name": "Big Cottonwood Canyon", "provider": "udot", "roadway": "SR-190" },
              "checkedAt": "2026-12-19T15:30:00.000Z",
              "road": {
                "status": "reported",
                "observations": [
                  { "segment": "SR-190", "condition": "Wet", "weather": null, "restriction": null, "updatedAt": null }
                ],
                "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }
              },
              "traction": {
                "status": "required",
                "publishedOrder": { "devicesRequired": true, "type": "traction_law", "direction": null },
                "scope": "sampled_checkpoints_only",
                "checkpoints": [
                  {
                    "id": "cp-1",
                    "name": "Canyon Mouth",
                    "direction": "East",
                    "milepost": 2.5,
                    "code": "R-1",
                    "updatedAt": null,
                    "statusChangedAt": null,
                    "fresh": false
                  }
                ],
                "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }
              },
              "closure": {
                "status": "directional",
                "events": [
                  { "id": 77, "scope": "directional", "direction": null, "updatedAt": null }
                ],
                "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }
              },
              "alerts": {
                "status": "unknown",
                "items": [],
                "source": { "url": "https://udottraffic.utah.gov", "updatedAt": null }
              }
            }
        """.trimIndent()
        val travel = json.decodeFromString<TravelCorridorResponse>(travelJson)
        val observation = travel.road.observations.single()
        assertEquals("Wet", observation.condition)
        assertNull(observation.weather)
        assertNull(observation.restriction)
        assertNull(observation.updatedAt)
        assertNull(travel.road.source.updatedAt)
        assertNull(travel.road.reason)
        val order = travel.traction.publishedOrder
        assertNotNull(order)
        assertTrue(order!!.devicesRequired)
        assertEquals("traction_law", order.type)
        assertNull(order.direction)
        val checkpoint = travel.traction.checkpoints.single()
        assertEquals(2.5, checkpoint.milepost, 0.001)
        assertNull(checkpoint.updatedAt)
        assertNull(checkpoint.statusChangedAt)
        assertFalse(checkpoint.fresh)
        val closureEvent = travel.closure.events.single()
        assertEquals(77, closureEvent.id)
        assertNull(closureEvent.direction)
        assertNull(closureEvent.updatedAt)

        // forecast.ts: HourlyHighlights peaks and snow lines, DashboardResponse.topResortSlug.
        val highlights = json.decodeFromString<HourlyHighlights>(
            """
            {
              "peakSnowHour": null,
              "peakGustHour": null,
              "minTempC": -4.5,
              "maxTempC": 1.5,
              "minSnowLineM": null,
              "maxSnowLineM": null,
              "total24hSnowCm": 0,
              "total72hSnowCm": 2,
              "total7dSnowCm": 9.5
            }
            """.trimIndent(),
        )
        assertNull(highlights.peakSnowHour)
        assertNull(highlights.peakGustHour)
        assertNull(highlights.minSnowLineM)
        assertNull(highlights.maxSnowLineM)
        assertEquals(-4.5, highlights.minTempC, 0.001)
        assertEquals(9.5, highlights.total7dSnowCm, 0.001)

        val dashboard = json.decodeFromString<DashboardResponse>(
            """
            {
              "generatedAt": "2026-07-01T12:00:00Z",
              "engineVersion": "1.5.35",
              "mlModelVersion": "cirque-3.2",
              "leaders": [],
              "totalResortsTracked": 42,
              "activeStormCount": 0,
              "maxSnow7dCm": 0,
              "topResortSlug": null,
              "summaryHeadline": "No active storms."
            }
            """.trimIndent(),
        )
        assertNull(dashboard.topResortSlug)
        assertEquals(42, dashboard.totalResortsTracked)
        assertEquals("No active storms.", dashboard.summaryHeadline)

        // accuracy.ts: lastVerifiedAt and coverage80pct on models, regions and edge models.
        val live = json.decodeFromString<LiveVerificationSummary>(
            """
            {
              "sampleCount": 0,
              "lastVerifiedAt": null,
              "source": "empty",
              "models": [
                { "modelId": "cirque", "displayName": "Cirque", "sampleCount": 3, "maeCm": 1.5, "crpsCm": 1.1, "coverage80pct": null, "brier12in": 0.2 }
              ],
              "regions": [
                { "key": "wasatch", "label": "Wasatch", "sampleCount": 3, "maeCm": 1.5, "crpsCm": 1.1, "coverage80pct": null, "brier12in": 0.2 }
              ],
              "edgeModels": [
                { "key": "edge-global", "label": "Edge Global", "sampleCount": 2, "maeCm": 2.5, "crpsCm": 1.9, "coverage80pct": 0.75, "brier12in": 0.1 }
              ]
            }
            """.trimIndent(),
        )
        assertNull(live.lastVerifiedAt)
        assertEquals("empty", live.source)
        assertNull(live.models.single().coverage80pct)
        assertNull(live.regions.single().coverage80pct)
        assertEquals("wasatch", live.regions.single().key)
        assertEquals(0.75, live.edgeModels.single().coverage80pct!!, 0.0001)
    }

    @Test
    fun defaultsOmittedOptionalFieldsAndArrays() {
        val travel = json.decodeFromString<TravelCorridorResponse>(
            """
            {
              "corridor": { "id": "donner-pass-i80", "name": "I-80 Donner Summit", "provider": "caltrans", "roadway": "I-80" },
              "checkedAt": "2026-12-19T15:30:00.000Z",
              "road": { "status": "unknown", "observations": [], "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null } },
              "traction": { "status": "not_required", "publishedOrder": null, "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null } },
              "closure": { "status": "unknown", "events": [], "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null } },
              "alerts": { "status": "unknown", "items": [], "source": { "url": "https://quickmap.dot.ca.gov/", "updatedAt": null } }
            }
            """.trimIndent(),
        )
        assertEquals("not_required", travel.traction.status)
        assertTrue(travel.traction.checkpoints.isEmpty())
        assertNull(travel.traction.scope)
        assertNull(travel.traction.reason)
        assertNull(travel.road.reason)
        assertNull(travel.closure.reason)
        assertNull(travel.alerts.reason)

        val live = json.decodeFromString<LiveVerificationSummary>(
            """{ "sampleCount": 12, "lastVerifiedAt": "2026-12-10T06:00:00Z", "source": "d1", "models": [] }""",
        )
        assertEquals(12, live.sampleCount)
        assertTrue(live.regions.isEmpty())
        assertTrue(live.edgeModels.isEmpty())

        val station = json.decodeFromString<SnotelObservation>(
            """
            {
              "stationId": "766",
              "stationName": "Snowbird",
              "network": "SNOTEL",
              "elevationM": 2938,
              "observedAt": "2026-12-19T12:00:00Z",
              "snowDepthCm": 180,
              "sweMm": 390,
              "snow24hCm": 16,
              "snow72hCm": 34,
              "tempC": -7
            }
            """.trimIndent(),
        )
        assertNull(station.densityPct)
        assertEquals(180.0, station.snowDepthCm, 0.001)
        val dense = json.decodeFromString<SnotelObservation>(
            """
            {
              "stationId": "766",
              "stationName": "Snowbird",
              "network": "SNOTEL",
              "elevationM": 2938,
              "observedAt": "2026-12-19T12:00:00Z",
              "snowDepthCm": 180,
              "sweMm": 390,
              "snow24hCm": 16,
              "snow72hCm": 34,
              "tempC": -7,
              "densityPct": 21.7
            }
            """.trimIndent(),
        )
        assertEquals(21.7, dense.densityPct!!, 0.001)

        // resort.ts: aspectDeg, slopeDeg and nwsGridId are optional; `featured` defaults to false.
        val resort = json.decodeFromString<Resort>(
            """
            {
              "slug": "niseko",
              "name": "Niseko United",
              "region": "Hokkaido",
              "country": "JP",
              "timezone": "Asia/Tokyo",
              "latitude": 42.86,
              "longitude": 140.7,
              "primaryAspect": "N",
              "bands": {
                "base": { "key": "base", "label": "Base", "elevationM": 260, "elevationFt": 853 },
                "mid": { "key": "mid", "label": "Mid", "elevationM": 800, "elevationFt": 2625, "aspectDeg": 10, "slopeDeg": 20 },
                "summit": { "key": "summit", "label": "Summit", "elevationM": 1200, "elevationFt": 3937 }
              },
              "stations": []
            }
            """.trimIndent(),
        )
        assertFalse(resort.featured)
        assertNull(resort.nwsGridId)
        assertNull(resort.bands.base.aspectDeg)
        assertNull(resort.bands.base.slopeDeg)
        assertEquals(10.0, resort.bands.mid.aspectDeg!!, 0.001)
        assertEquals(ElevationBandKey.SUMMIT, resort.bands.summit.key)
    }

    private fun compareItemJson(snowQuality: String): String = """
        {
          "slug": "alta",
          "name": "Alta",
          "region": "Utah",
          "country": "US",
          "midElevationM": 2895.0,
          "snow24h": { "p10Cm": 15.0, "p50Cm": 22.0, "p90Cm": 30.0 },
          "snow48h": { "p10Cm": 25.0, "p50Cm": 36.0, "p90Cm": 48.0 },
          "snow7d": { "p10Cm": 40.0, "p50Cm": 55.0, "p90Cm": 75.0 },
          "avgSlr24h": 14.0,
          "snowQuality": $snowQuality,
          "powderScore": 9.2,
          "confidencePct": 86.0,
          "currentTempC": -8.0,
          "windHoldRisk": "low",
          "futureTopLevelField": { "nested": [1, 2, 3] }
        }
    """.trimIndent()

    @Test
    fun decodesEverySnowQualityAndCoercesUnknownValues() {
        val known = mapOf(
            "blower" to SnowQuality.BLOWER,
            "dry_powder" to SnowQuality.DRY_POWDER,
            "packed_powder" to SnowQuality.PACKED_POWDER,
            "wet_heavy" to SnowQuality.WET_HEAVY,
            "wind_affected" to SnowQuality.WIND_AFFECTED,
            "mixed_rain_snow" to SnowQuality.MIXED_RAIN_SNOW,
            "dry" to SnowQuality.DRY,
        )
        assertEquals("Every enum constant should be covered", SnowQuality.entries.toSet(), known.values.toSet())
        for ((wire, expected) in known) {
            val item = json.decodeFromString<CompareResortItem>(compareItemJson("\"$wire\""))
            assertEquals(wire, expected, item.snowQuality)
        }

        // Questionable: a quality this build does not know (or a null) is shown as "Dry" rather than hidden.
        val unknown = json.decodeFromString<CompareResortItem>(compareItemJson("\"graupel_v2\""))
        assertEquals(SnowQuality.DRY, unknown.snowQuality)
        assertEquals(9.2, unknown.powderScore, 0.001)
        val nullQuality = json.decodeFromString<CompareResortItem>(compareItemJson("null"))
        assertEquals(SnowQuality.DRY, nullQuality.snowQuality)

        val hourly = json.decodeFromString<HourlyPoint>(
            """
            {
              "time": "2026-12-10T06:00:00-07:00",
              "tempC": -10.2,
              "apparentTempC": -16.8,
              "precipMm": 2.2,
              "snowfallCm": 3.2,
              "snowP10Cm": 2.2,
              "snowP90Cm": 4.5,
              "slr": 14.5,
              "windKph": 24.0,
              "windGustKph": 39.0,
              "windDirDeg": 300,
              "freezingLevelM": 1750,
              "snowLineM": 1520,
              "precipProbPct": 92,
              "cloudCoverPct": 98,
              "visibilityM": 650,
              "snowQuality": "sastrugi"
            }
            """.trimIndent(),
        )
        assertEquals(SnowQuality.DRY, hourly.snowQuality)
        assertEquals(300.0, hourly.windDirDeg, 0.001)
    }

    @Test
    fun ignoresUnknownKeysAtEveryLevel() {
        // compareItemJson carries an unknown top-level key holding a nested structure.
        val item = json.decodeFromString<CompareResortItem>(compareItemJson("\"blower\""))
        assertEquals("alta", item.slug)
        assertEquals(SnowQuality.BLOWER, item.snowQuality)
        assertEquals("low", item.windHoldRisk)

        val dashboard = json.decodeFromString<DashboardResponse>(
            """
            {
              "schemaVersion": 9,
              "generatedAt": "2026-12-10T05:00:00Z",
              "engineVersion": "1.5.35",
              "mlModelVersion": "cirque-3.2",
              "leaders": [${compareItemJson("\"wet_heavy\"")}],
              "totalResortsTracked": 42,
              "activeStormCount": 6,
              "maxSnow7dCm": 51.0,
              "topResortSlug": "alta",
              "summaryHeadline": "Storm cycle.",
              "experiments": { "newCard": true, "weights": [0.1, 0.9] }
            }
            """.trimIndent(),
        )
        assertEquals(6, dashboard.activeStormCount)
        assertEquals(SnowQuality.WET_HEAVY, dashboard.leaders.single().snowQuality)
        assertEquals("Storm cycle.", dashboard.summaryHeadline)

        val band = json.decodeFromString<BandForecast>(
            """
            {
              "band": "summit",
              "elevationM": 3374,
              "elevationFt": 11068,
              "snowOvernightCm": 4.0,
              "snow24h": { "p10Cm": 5.0, "p50Cm": 8.0, "p90Cm": 12.0, "p99Cm": 20.0 },
              "snow48h": { "p10Cm": 6.0, "p50Cm": 9.0, "p90Cm": 13.0 },
              "snow7d": { "p10Cm": 7.0, "p50Cm": 10.0, "p90Cm": 14.0 },
              "currentTempC": -12.5,
              "currentWindKph": 40.0,
              "avgSlr24h": 16.0,
              "snowQuality": "wind_affected",
              "powderScore": 6.1,
              "hourly": [],
              "daily": [],
              "avalancheDanger": "considerable"
            }
            """.trimIndent(),
        )
        assertEquals(ElevationBandKey.SUMMIT, band.band)
        assertEquals(12.0, band.snow24h.p90Cm, 0.001)
        assertEquals(SnowQuality.WIND_AFFECTED, band.snowQuality)
        assertNull(band.hourlyHighlights)
        assertNull(band.microclimateNote)
        assertNull(band.summerMetrics)
    }

    @Test
    fun decodesPowderAlertRuleFromTheContractShape() {
        // Shape of PowderAlertRuleSchema in packages/contracts/src/powder-alerts.ts (all five keys present).
        val anyResort = json.decodeFromString<PowderAlertRule>(
            """{ "id": "rule-any", "resortSlug": null, "minSnow24hCm": 15, "minPowderScore": 7.5, "isEnabled": true }""",
        )
        assertEquals(PowderAlertRule(id = "rule-any"), anyResort)
        assertNull(anyResort.resortSlug)

        val scoped = json.decodeFromString<List<PowderAlertRule>>(
            """
            [
              { "id": "rule-alta", "resortSlug": "alta", "minSnow24hCm": 30, "minPowderScore": 9, "isEnabled": false },
              { "id": "rule-zero", "resortSlug": "snowbird", "minSnow24hCm": 0, "minPowderScore": 0, "isEnabled": true }
            ]
            """.trimIndent(),
        )
        assertEquals(
            listOf(
                PowderAlertRule(
                    id = "rule-alta",
                    resortSlug = "alta",
                    minSnow24hCm = 30.0,
                    minPowderScore = 9.0,
                    isEnabled = false,
                ),
                PowderAlertRule(
                    id = "rule-zero",
                    resortSlug = "snowbird",
                    minSnow24hCm = 0.0,
                    minPowderScore = 0.0,
                    isEnabled = true,
                ),
            ),
            scoped,
        )

        // The contract defaults (15 cm, 7.5) match the Kotlin defaults.
        assertEquals(15.0, PowderAlertRule.DEFAULT_MIN_SNOW_24H_CM, 0.0)
        assertEquals(7.5, PowderAlertRule.DEFAULT_MIN_POWDER_SCORE, 0.0)
    }
}
