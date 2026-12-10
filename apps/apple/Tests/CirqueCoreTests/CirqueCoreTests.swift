import CirqueCore
import Foundation
import Testing

@Suite("CirqueCore Contract & Engine Tests")
struct CirqueCoreTests {
    @Test("Decodes bundled resorts.json fixture")
    func decodesResortsFixture() throws {
        let resorts = try CirqueFixtures.loadResorts()
        #expect(resorts.count >= 32)

        let slugs = Set(resorts.map(\.slug))
        for expectedSlug in ["alta", "whistler-blackcomb", "zermatt", "niseko", "portillo", "remarkables"] {
            #expect(slugs.contains(expectedSlug))
        }

        let alta = resorts.first { $0.slug == "alta" }
        #expect(alta != nil)
        #expect(alta?.name == "Alta Ski Area")
        #expect(alta?.region == "Utah Wasatch")
        #expect(alta?.featured == true)
        #expect(alta?.bands.mid.elevationM == 2945)
        #expect(alta?.bands.summit.label == "Mt. Baldy")
        #expect(alta?.stations.count == 2)
        #expect(alta?.stations.first?.network == .snotel)
    }

    @Test("Decodes bundled forecast-alta.json fixture")
    func decodesAltaForecastFixture() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()
        #expect(forecast.resortSlug == "alta")
        #expect(forecast.briefing.powderDayAlert == true)
        #expect(forecast.briefing.windHoldRisk == .low)
        #expect(forecast.briefing.modelAgreementPct == 86)

        #expect(forecast.bands.base.snow24h.p50Cm == 13.5)
        #expect(forecast.bands.mid.snow24h.p50Cm == 18.2)
        #expect(forecast.bands.summit.snow24h.p50Cm == 21.8)
        #expect(forecast.bands.mid.snowQuality == .blower)
        #expect(forecast.bands.mid.powderScore == 9.1)

        #expect(forecast.bands.mid.hourly.count == 1)
        #expect(forecast.bands.mid.daily.count == 1)
        #expect(forecast.models.count == 4)
        #expect(forecast.provenance.cacheStatus == .live)
    }

    @Test("Decodes bundled accuracy-scorecard.json fixture")
    func decodesAccuracyScorecardFixture() throws {
        let scorecard = try CirqueFixtures.loadAccuracyScorecard()
        #expect(scorecard.powderBenchCompatible == true)
        #expect(scorecard.models.count == 5)
        #expect(scorecard.horizons.count == 4)

        let cirqueML = scorecard.models.first { $0.modelId == "cirque_ml_v1" }
        #expect(cirqueML?.category == .cirqueML)
        #expect((cirqueML?.maeCm ?? 0) > 0)
        #expect((cirqueML?.skillScoreVsRaw ?? 0) > 0)
        #expect(scorecard.horizons.first?.horizonHours == 24)
        #expect((scorecard.horizons.first?.improvementPct ?? 0) > 0)
    }

    @Test("PowderAlertEngine triggers when thresholds are met")
    func powderAlertTriggers() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()
        let rule = PowderAlertRule(
            resortSlug: "alta",
            preferredBand: .mid,
            minSnow24hCm: 15.0,
            minPowderScore: 8.5,
            isEnabled: true
        )

        let matches = PowderAlertEngine.evaluate(forecast: forecast, rules: [rule])
        #expect(matches.count == 1)
        #expect(matches.first?.resortSlug == "alta")
        #expect(matches.first?.band == .mid)
        #expect(matches.first?.snow24hCm == 18.2)
    }

    @Test("PowderAlertEngine filters by threshold, band, resort, and enabled state")
    func powderAlertFilters() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()

        let tooHighSnow = PowderAlertRule(resortSlug: "alta", preferredBand: .base, minSnow24hCm: 15.0, minPowderScore: 7.0)
        let tooHighScore = PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 10.0, minPowderScore: 9.5)
        let wrongResort = PowderAlertRule(resortSlug: "snowbird", preferredBand: .mid, minSnow24hCm: 5.0, minPowderScore: 5.0)
        let disabled = PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 5.0, minPowderScore: 5.0, isEnabled: false)
        let wildcardMatch = PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 20.0, minPowderScore: 8.5, isEnabled: true)

        let matches = PowderAlertEngine.evaluate(
            forecast: forecast,
            rules: [tooHighSnow, tooHighScore, wrongResort, disabled, wildcardMatch]
        )
        #expect(matches.count == 1)
        #expect(matches.first?.band == .summit)
    }

    @Test("CirqueUnits converts and formats imperial and metric values")
    func unitConversionsAndFormatting() {
        #expect(abs(CirqueUnits.cmToInches(25.4) - 10.0) < 0.001)
        #expect(abs(CirqueUnits.inchesToCm(10.0) - 25.4) < 0.001)
        #expect(abs(CirqueUnits.celsiusToFahrenheit(0.0) - 32.0) < 0.001)
        #expect(abs(CirqueUnits.celsiusToFahrenheit(-10.0) - 14.0) < 0.001)
        #expect(abs(CirqueUnits.kphToMph(100.0) - 62.1371) < 0.01)
        #expect(abs(CirqueUnits.metersToFeet(1000.0) - 3280.84) < 0.1)

        #expect(CirqueUnits.formatSnow(18.2, unit: .metric) == "18.2 cm")
        #expect(CirqueUnits.formatSnow(25.4, unit: .imperial) == "10.0\"")
        #expect(CirqueUnits.formatTemp(-8.6, unit: .metric) == "-9°C")
        #expect(CirqueUnits.formatTemp(0.0, unit: .imperial) == "32°F")

        let range = SnowRange(p10Cm: 12.7, p50Cm: 18.2, p90Cm: 25.4)
        #expect(CirqueUnits.formatSnowRange(range, unit: .metric) == "13–25 cm")
        #expect(CirqueUnits.formatSnowRange(range, unit: .imperial) == "5–10\"")
    }

    @Test("Decodes AlertsResponse and WeatherAlert JSON")
    func decodesAlertsResponse() throws {
        let json = """
        {
          "resortSlug": "alta",
          "resortName": "Alta Ski Area",
          "alerts": [
            {
              "id": "nws-slc-1",
              "event": "Winter Storm Warning",
              "severity": "severe",
              "headline": "Winter Storm Warning for Wasatch Mountains",
              "description": "Heavy snow expected above 7000 feet.",
              "startsAt": "2026-12-10T06:00:00Z",
              "expiresAt": "2026-12-11T12:00:00Z",
              "source": "NOAA NWS"
            },
            {
              "id": "nws-slc-2",
              "event": "Wind Advisory",
              "severity": "unexpected_value",
              "headline": "Gusty ridge winds expected",
              "description": "Ridge gusts up to 55 mph.",
              "startsAt": "2026-12-10T08:00:00Z",
              "expiresAt": "2026-12-10T20:00:00Z",
              "source": "NOAA NWS"
            }
          ],
          "updatedAt": "2026-12-10T05:00:00Z"
        }
        """
        let response = try JSONDecoder().decode(AlertsResponse.self, from: Data(json.utf8))
        #expect(response.id == "alta")
        #expect(response.resortSlug == "alta")
        #expect(response.resortName == "Alta Ski Area")
        #expect(response.updatedAt == "2026-12-10T05:00:00Z")
        #expect(response.alerts.count == 2)

        let first = try #require(response.alerts.first)
        #expect(first.id == "nws-slc-1")
        #expect(first.event == "Winter Storm Warning")
        #expect(first.severity == .severe)
        #expect(first.headline == "Winter Storm Warning for Wasatch Mountains")
        #expect(first.description == "Heavy snow expected above 7000 feet.")
        #expect(first.source == "NOAA NWS")

        #expect(response.alerts.last?.severity == .unknown)
    }

    @Test("Decodes SearchLocationResult JSON for curated and global locations")
    func decodesSearchLocationResult() throws {
        let json = """
        [
          {
            "name": "Zermatt",
            "region": "Valais",
            "country": "CH",
            "latitude": 46.0207,
            "longitude": 7.7491,
            "elevationM": 1620,
            "timezone": "Europe/Zurich",
            "isCurated": false
          },
          {
            "slug": "alta",
            "name": "Alta Ski Area",
            "region": "Utah Wasatch",
            "country": "US",
            "latitude": 40.5885,
            "longitude": -111.638,
            "elevationM": 2945,
            "timezone": "America/Denver",
            "isCurated": true
          }
        ]
        """
        let results = try JSONDecoder().decode([SearchLocationResult].self, from: Data(json.utf8))
        #expect(results.count == 2)

        let zermatt = results[0]
        #expect(zermatt.slug == nil)
        #expect(zermatt.name == "Zermatt")
        #expect(zermatt.region == "Valais")
        #expect(zermatt.country == "CH")
        #expect(zermatt.elevationM == 1620)
        #expect(zermatt.timezone == "Europe/Zurich")
        #expect(zermatt.isCurated == false)
        #expect(!zermatt.id.isEmpty)

        let alta = results[1]
        #expect(alta.slug == "alta")
        #expect(alta.id == "alta")
        #expect(alta.isCurated == true)
    }
}
