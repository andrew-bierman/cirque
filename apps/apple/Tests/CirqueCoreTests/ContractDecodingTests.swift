import CirqueCore
import Foundation
import Testing

/// Fields that `packages/contracts` marks `.optional()` may be absent, and `.nullable()` ones arrive as `null`.
/// The Swift models must accept both spellings for every such field.
@Suite("Contract decoding: optional keys, explicit nulls and enum strictness")
struct ContractDecodingTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func bandJSON(_ key: String, extra: String = "") -> String {
        #"{"key":"\#(key)","label":"\#(key) label","elevationM":2945,"elevationFt":9662\#(extra)}"#
    }

    /// The bundled Alta forecast with extra keys written onto its mid band.
    private func altaForecastData(midBandOverrides: [String: Any]) throws -> Data {
        let object = try JSONSerialization.jsonObject(with: CirqueFixtures.loadData(named: "forecast-alta"))
        var root = try #require(object as? [String: Any])
        var bands = try #require(root["bands"] as? [String: Any])
        var mid = try #require(bands["mid"] as? [String: Any])
        for (key, value) in midBandOverrides {
            mid[key] = value
        }
        bands["mid"] = mid
        root["bands"] = bands
        return try JSONSerialization.data(withJSONObject: root)
    }

    @Test("ElevationBand: aspectDeg and slopeDeg may be absent, null or present")
    func elevationBandOptionals() throws {
        let absent = try decode(ElevationBand.self, bandJSON("mid"))
        #expect(absent.key == .mid)
        #expect(absent.aspectDeg == nil)
        #expect(absent.slopeDeg == nil)

        let nulls = try decode(ElevationBand.self, bandJSON("mid", extra: #","aspectDeg":null,"slopeDeg":null"#))
        #expect(nulls == absent)

        let present = try decode(ElevationBand.self, bandJSON("mid", extra: #","aspectDeg":315,"slopeDeg":28.5"#))
        #expect(present.aspectDeg == 315)
        #expect(present.slopeDeg == 28.5)
    }

    @Test("Resort: featured defaults to false and nwsGridId to nil when absent or null")
    func resortOptionals() throws {
        func resortJSON(extra: String) -> String {
            """
            {
              "slug": "test-peak", "name": "Test Peak", "region": "Testland", "country": "US",
              "timezone": "America/Denver", "latitude": 40.5, "longitude": -111.6, "primaryAspect": "N",
              "bands": {
                "base": \(bandJSON("base")), "mid": \(bandJSON("mid")), "summit": \(bandJSON("summit"))
              },
              "stations": []\(extra)
            }
            """
        }

        let absent = try decode(Resort.self, resortJSON(extra: ""))
        #expect(absent.slug == "test-peak")
        #expect(absent.featured == false)
        #expect(absent.nwsGridId == nil)
        #expect(absent.stations.isEmpty)

        let nulls = try decode(Resort.self, resortJSON(extra: #", "featured": null, "nwsGridId": null"#))
        #expect(nulls == absent)

        let present = try decode(Resort.self, resortJSON(extra: #", "featured": true, "nwsGridId": "SLC""#))
        #expect(present.featured == true)
        #expect(present.nwsGridId == "SLC")
    }

    @Test("BandForecast: hourlyHighlights, microclimateNote and summerMetrics may be absent or null")
    func bandForecastOptionals() throws {
        // The bundled fixture omits all three keys.
        let absent = try CirqueFixtures.loadAltaForecast()
        #expect(absent.bands.mid.hourlyHighlights == nil)
        #expect(absent.bands.mid.microclimateNote == nil)
        #expect(absent.bands.mid.summerMetrics == nil)

        let nullData = try altaForecastData(midBandOverrides: [
            "hourlyHighlights": NSNull(),
            "microclimateNote": NSNull(),
            "summerMetrics": NSNull()
        ])
        let nulls = try JSONDecoder().decode(ForecastResponse.self, from: nullData)
        #expect(nulls.resortSlug == "alta")
        #expect(nulls.bands.mid.hourlyHighlights == nil)
        #expect(nulls.bands.mid.microclimateNote == nil)
        #expect(nulls.bands.mid.summerMetrics == nil)
        #expect(nulls.bands.mid.snowQuality == absent.bands.mid.snowQuality)
    }

    @Test("DashboardResponse: topResortSlug may be null or absent")
    func dashboardTopResortSlug() throws {
        func dashboardJSON(extra: String) -> String {
            """
            {
              "generatedAt": "2026-12-10T06:00:00Z", "engineVersion": "1.0.0", "mlModelVersion": "cirque-3.2",
              "leaders": [], "totalResortsTracked": 0, "activeStormCount": 0, "maxSnow7dCm": 0,
              "summaryHeadline": "No active storm systems tracked."\(extra)
            }
            """
        }

        let null = try decode(DashboardResponse.self, dashboardJSON(extra: #", "topResortSlug": null"#))
        #expect(null.topResortSlug == nil)
        #expect(null.leaders.isEmpty)

        let absent = try decode(DashboardResponse.self, dashboardJSON(extra: ""))
        #expect(absent == null)

        let present = try decode(DashboardResponse.self, dashboardJSON(extra: #", "topResortSlug": "alta""#))
        #expect(present.topResortSlug == "alta")
    }

    @Test("SnotelObservation: densityPct may be absent, null or present")
    func snotelDensityOptional() throws {
        func stationJSON(extra: String) -> String {
            """
            {
              "stationId": "766", "stationName": "Snowbird", "network": "SNOTEL", "elevationM": 2938,
              "observedAt": "2026-12-10T03:00:00Z", "snowDepthCm": 120, "sweMm": 250,
              "snow24hCm": 4.5, "snow72hCm": 12, "tempC": -8.2\(extra)
            }
            """
        }

        let absent = try decode(SnotelObservation.self, stationJSON(extra: ""))
        #expect(absent.id == "766")
        #expect(absent.densityPct == nil)
        let null = try decode(SnotelObservation.self, stationJSON(extra: #", "densityPct": null"#))
        #expect(null == absent)
        let present = try decode(SnotelObservation.self, stationJSON(extra: #", "densityPct": 7.4"#))
        #expect(present.densityPct == 7.4)
    }

    @Test("LiveVerificationSummary: nullable timestamps and coverage, optional breakdowns")
    func liveVerificationOptionals() throws {
        let empty = try decode(
            LiveVerificationSummary.self,
            #"{"sampleCount":0,"lastVerifiedAt":null,"source":"empty","models":[]}"#
        )
        #expect(empty.sampleCount == 0)
        #expect(empty.lastVerifiedAt == nil)
        #expect(empty.source == .empty)
        #expect(empty.regions == nil)
        #expect(empty.edgeModels == nil)

        let explicitNulls = try decode(
            LiveVerificationSummary.self,
            #"{"sampleCount":0,"source":"empty","models":[],"regions":null,"edgeModels":null}"#
        )
        #expect(explicitNulls == empty)

        let withModels = try decode(
            LiveVerificationSummary.self,
            """
            {
              "sampleCount": 12, "lastVerifiedAt": "2026-12-18T06:00:00Z", "source": "d1",
              "models": [
                {"modelId":"gfs","displayName":"GFS","sampleCount":12,"maeCm":4.1,"crpsCm":3.0,
                 "coverage80pct":null,"brier12in":0.07},
                {"modelId":"hrrr","displayName":"HRRR","sampleCount":12,"maeCm":3.6,"crpsCm":2.7,"brier12in":0.05}
              ],
              "regions": [
                {"key":"utah-wasatch","label":"Utah Wasatch","sampleCount":12,"maeCm":2.4,"crpsCm":1.7,
                 "coverage80pct":null,"brier12in":0.03}
              ]
            }
            """
        )
        #expect(withModels.models.map(\.coverage80pct) == [nil, nil])
        #expect(withModels.regions?.first?.coverage80pct == nil)
        #expect(withModels.regions?.count == 1)
        #expect(withModels.edgeModels == nil)
    }

    @Test("SearchLocationResult: a null or absent slug falls back to a coordinate id")
    func searchLocationSlugOptional() throws {
        func locationJSON(extra: String) -> String {
            """
            {
              "name": "Zermatt", "region": "Valais", "country": "CH", "latitude": 46.0207,
              "longitude": 7.7491, "elevationM": 1620, "timezone": "Europe/Zurich", "isCurated": false\(extra)
            }
            """
        }

        let absent = try decode(SearchLocationResult.self, locationJSON(extra: ""))
        #expect(absent.slug == nil)
        #expect(absent.id == "Zermatt-46.0207-7.7491")
        let null = try decode(SearchLocationResult.self, locationJSON(extra: #", "slug": null"#))
        #expect(null == absent)
        let curated = try decode(SearchLocationResult.self, locationJSON(extra: #", "slug": "zermatt""#))
        #expect(curated.id == "zermatt")
    }

    @Test("Travel models: nullable and optional members decode from null and from absence")
    func travelOptionals() throws {
        let traction = try decode(
            TravelCorridorTraction.self,
            #"{"status":"not_required","publishedOrder":null,"source":{"url":"https://example.org","updatedAt":null}}"#
        )
        #expect(traction.status == .notRequired)
        #expect(traction.publishedOrder == nil)
        #expect(traction.scope == nil)
        #expect(traction.checkpoints == nil)
        #expect(traction.reason == nil)
        #expect(traction.source.updatedAt == nil)

        let source = try decode(TravelCorridorSource.self, #"{"url":"https://example.org"}"#)
        #expect(source == traction.source)

        let order = try decode(
            TravelPublishedOrder.self,
            #"{"devicesRequired":false,"type":"4WD or chains","direction":null}"#
        )
        #expect(order.direction == nil)
        #expect(order.devicesRequired == false)

        let checkpoint = try decode(
            TravelTractionCheckpoint.self,
            """
            {"id":"cp-1","name":"Kingvale","direction":"East","milepost":170.57,"code":"R-0",
             "updatedAt":null,"statusChangedAt":null,"fresh":false}
            """
        )
        #expect(checkpoint.updatedAt == nil)
        #expect(checkpoint.statusChangedAt == nil)
        #expect(checkpoint.fresh == false)

        let event = try decode(
            TravelClosureEvent.self,
            #"{"id":9,"scope":"both_directions","direction":null,"updatedAt":null}"#
        )
        #expect(event.scope == .bothDirections)
        #expect(event.direction == nil)
        #expect(event.updatedAt == nil)

        let observation = try decode(
            TravelCorridorObservation.self,
            #"{"segment":"Up","condition":"Dry","weather":null,"restriction":null,"updatedAt":null}"#
        )
        #expect(observation.weather == nil)
        #expect(observation.restriction == nil)
        #expect(observation.id == "Up-Dry-")
    }

    @Test("Travel and alert enums map unknown raw values to .unknown")
    func tolerantEnumsFallBackToUnknown() throws {
        let tractionScopes = try decode([TravelTractionScope].self, #"["whole_corridor"]"#)
        #expect(tractionScopes == [.unknown])
        let closureScopes = try decode([TravelClosureScope].self, #"["one_lane"]"#)
        #expect(closureScopes == [.unknown])
        let tractionStatuses = try decode([TravelTractionStatus].self, #"["advised","not_required"]"#)
        #expect(tractionStatuses == [.unknown, .notRequired])
        let severities = try decode([AlertSeverity].self, #"["catastrophic","SEVERE","Minor"]"#)
        #expect(severities == [.unknown, .severe, .minor])
    }

    // Pinned behaviour, not a requirement: the forecast and catalogue enums have no fallback case, so a value
    // the API adds later (a new snow-quality class, a new station network) fails decoding of the whole response
    // and the app drops to its offline path. If these enums gain a tolerant decoder, update this test.
    @Test("Forecast and catalogue enums currently reject unknown raw values")
    func strictEnumsRejectUnknownRawValues() throws {
        #expect(throws: DecodingError.self) { _ = try decode([SnowQuality].self, #"["graupel"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([WindHoldRisk].self, #"["extreme"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([StationNetwork].self, #"["AVALANCHE_CA"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([CacheStatus].self, #"["revalidated"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([ElevationBandKey].self, #"["ridge"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([ModelCategory].self, #"["ai_global"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([LiveVerificationSource].self, #"["r2"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([LightningRisk].self, #"["extreme"]"#) }
        #expect(throws: DecodingError.self) { _ = try decode([TrailCondition].self, #"["Icy"]"#) }

        // One unknown value inside a full forecast is enough to lose the forecast.
        let data = try altaForecastData(midBandOverrides: ["snowQuality": "graupel"])
        #expect(throws: DecodingError.self) { _ = try JSONDecoder().decode(ForecastResponse.self, from: data) }
    }
}
