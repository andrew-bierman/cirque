import CirqueCore
import Foundation
import Testing

/// The sentences every Apple screen shows about the age and origin of its numbers.
@Suite("Data status")
struct DataStatusTests {
    private static let locale = Locale(identifier: "en_US")
    /// 7:00 AM in Denver.
    private static let now = Date(timeIntervalSince1970: 1_797_084_000)

    private static func forecast(madeHoursAgo: Double?) throws -> ForecastResponse {
        let base = try CirqueFixtures.loadAltaForecast()
        let madeAt = madeHoursAgo.map { now.addingTimeInterval(-$0 * 3600).formatted(.iso8601) }
        return ForecastResponse(
            resortSlug: base.resortSlug, resortName: base.resortName, region: base.region,
            timezone: "America/Denver", briefing: base.briefing, bands: base.bands, models: base.models,
            provenance: Provenance(
                generatedAt: madeAt ?? "soon", engineVersion: "1", mlModelVersion: "1",
                modelsUsed: [], dataSources: [], cacheStatus: .live
            )
        )
    }

    private static func status(
        madeHoursAgo: Double?,
        source: ForecastSource,
        connection: ForecastStatus.Connection = .init()
    ) throws -> ForecastStatus {
        ForecastStatus(
            forecast: try forecast(madeHoursAgo: madeHoursAgo), source: source,
            connection: connection, now: now, locale: locale
        )
    }

    // MARK: - Forecast

    @Test("A current forecast says when it was made and shows no banner")
    func currentForecast() throws {
        let status = try Self.status(madeHoursAgo: 0.5, source: .live)
        #expect(status.state == .current)
        #expect(status.madeLabel == "Made 6:30 AM MST (30 min ago)")
        #expect(status.bannerText == nil)
    }

    @Test("A forecast kept while the models are down says so, with its time and age")
    func staleForecast() throws {
        let status = try Self.status(madeHoursAgo: 5, source: .stale)
        #expect(status.state == .old)
        #expect(status.bannerText == "Weather models could not be reached. Made 2:00 AM MST (5 h ago)")
    }

    @Test("A live answer older than three hours is out of date")
    func outOfDateForecast() throws {
        #expect(try Self.status(madeHoursAgo: 2.9, source: .live).state == .current)
        let status = try Self.status(madeHoursAgo: 4, source: .live)
        #expect(status.state == .old)
        #expect(status.bannerText == "This forecast is out of date. Made 3:00 AM MST (4 h ago)")
    }

    @Test("A saved forecast is never shown as current, however new it is")
    func savedForecast() throws {
        let source = ForecastSource.cached(Self.now)
        let cases: [(ForecastStatus.Connection, String)] = [
            (.init(isRefreshing: true), "Saved forecast, updating now."),
            (.init(areModelsDown: true), "Weather models could not be reached."),
            (.init(isOffline: true), "Offline, showing a saved forecast."),
            (.init(), "Couldn't refresh this forecast.")
        ]
        for (connection, warning) in cases {
            let status = try Self.status(madeHoursAgo: 1, source: source, connection: connection)
            #expect(status.state == .old)
            #expect(status.bannerText == "\(warning) Made 6:00 AM MST (1 h ago)")
        }
    }

    @Test("An old saved forecast shows its date and its age in days")
    func savedForecastFromDaysAgo() throws {
        let status = try Self.status(
            madeHoursAgo: 72, source: .cached(Self.now), connection: .init(isOffline: true)
        )
        #expect(status.madeLabel.contains("(3 days ago)"))
        #expect(status.madeLabel.contains("Dec"))
    }

    @Test("Sample data is named in every connection state and never given a time")
    func sampleForecast() throws {
        let connections: [ForecastStatus.Connection] = [
            .init(), .init(isRefreshing: true), .init(isOffline: true), .init(areModelsDown: true)
        ]
        for connection in connections {
            let status = try Self.status(madeHoursAgo: 0, source: .bundledPreview, connection: connection)
            #expect(status.state == .sample)
            #expect(status.bannerText?.contains("Sample data, not a forecast.") == true)
            #expect(status.madeLabel == "Sample data, not a forecast.")
        }
    }

    @Test("A forecast with an unreadable time does not invent one")
    func unknownTime() throws {
        #expect(try Self.status(madeHoursAgo: nil, source: .live).madeLabel == "Made at an unknown time")
    }

    // MARK: - Alerts

    private static func alertsState(status: String?, alerts: Int = 0, updatedHoursAgo: Double = 0) throws -> AlertsState {
        let updatedAt = now.addingTimeInterval(-updatedHoursAgo * 3600).formatted(.iso8601)
        let statusField = status.map { #""status":"\#($0)","# } ?? ""
        let alert = #"{"id":"a","event":"Wind Advisory","severity":"moderate","headline":"h","description":"d","startsAt":"2026-12-10T00:00:00Z","expiresAt":"2026-12-20T00:00:00Z","source":"NWS"}"#
        let list = Array(repeating: alert, count: alerts).joined(separator: ",")
        let json = """
        {"resortSlug":"alta","resortName":"Alta",\(statusField)"alerts":[\(list)],"updatedAt":"\(updatedAt)"}
        """
        return try JSONDecoder().decode(AlertsResponse.self, from: Data(json.utf8)).state(receivedAt: now)
    }

    private static func message(_ state: AlertsState, hasAlerts: Bool = false) -> String? {
        state.message(hasAlerts: hasAlerts, timezone: "America/Denver", now: now, locale: locale)
    }

    @Test("Only a current answer says there are no alerts")
    func alertMessages() throws {
        let noAlerts = "No active weather alerts."
        #expect(Self.message(try Self.alertsState(status: "current")) == noAlerts)
        #expect(Self.message(try Self.alertsState(status: "current"), hasAlerts: true) == nil)
        #expect(Self.message(.loading) == nil)
        #expect(
            Self.message(try Self.alertsState(status: "not_covered"))
                == "No official alert service covers this mountain."
        )
        // An API without the field, or with a newer status, may be giving an incomplete answer.
        for status in ["unavailable", "something_new", nil] {
            let state = try Self.alertsState(status: status)
            #expect(Self.message(state) == "Weather alerts could not be checked.")
        }
    }

    @Test("Alerts from an earlier check say when that check was")
    func alertsFromEarlierCheck() throws {
        let state = try Self.alertsState(status: "unavailable", alerts: 1, updatedHoursAgo: 2)
        #expect(
            Self.message(state, hasAlerts: true)
                == "Weather alerts could not be checked. Last checked 5:00 AM MST (2 h ago)"
        )
    }

    // MARK: - Stations

    private static func observations(observedHoursAgo: Double, missing: String?) throws -> ObservationsResponse {
        let observedAt = now.addingTimeInterval(-observedHoursAgo * 3600).formatted(.iso8601)
        let missingField = missing.map { #","missing":\#($0)"# } ?? ""
        let json = """
        {"resortSlug":"alta","resortName":"Alta","updatedAt":"\(observedAt)","stations":[{
          "stationId":"766:UT:SNTL","stationName":"Snowbird","network":"SNOTEL","elevationM":2938,"sweMm":0,"snowDepthCm":120,
          "snow24hCm":0,"snow72hCm":12,"tempC":-4,"observedAt":"\(observedAt)"\(missingField)}]}
        """
        return try JSONDecoder().decode(ObservationsResponse.self, from: Data(json.utf8))
    }

    @Test("A missing reading is a dash on screen and words in VoiceOver, never 0")
    func missingReadings() throws {
        let format = { (value: Double) in "\(value)" }
        let response = try Self.observations(observedHoursAgo: 1, missing: #"["snow24hCm","sweMm"]"#)
        let station = try #require(response.stations.first)
        #expect(station.text(.snow24hCm, format: format) == "—")
        #expect(station.spokenText(.snow24hCm, format: format) == "not reported")
        #expect(station.text(.sweMm, format: format) == "—")
        #expect(station.text(.snow72hCm, format: format) == "12.0")
        #expect(station.text(.tempC, format: format) == "-4.0")
    }

    @Test("A measured 0 stays 0, also from an API without the missing list")
    func measuredZero() throws {
        let response = try Self.observations(observedHoursAgo: 1, missing: nil)
        let station = try #require(response.stations.first)
        #expect(station.text(.snow24hCm) { "\($0)" } == "0.0")
        #expect(response.silentStationsText == nil)
    }

    @Test("A station silent for over a day is named instead of showing its old reading")
    func silentStation() throws {
        let recent = try Self.observations(observedHoursAgo: 23, missing: nil)
        #expect(recent.keepingRecentReadings(now: Self.now) == recent)

        let old = try Self.observations(observedHoursAgo: 25, missing: nil).keepingRecentReadings(now: Self.now)
        #expect(old.stations.isEmpty)
        #expect(old.silentStationsText == "No recent reading from Snowbird.")
    }

    @Test("Mixed recent and silent stations partition cleanly in a single pass")
    func mixedRecentAndSilentStations() throws {
        let freshAt = Self.now.addingTimeInterval(-3600).formatted(.iso8601)
        let staleAt = Self.now.addingTimeInterval(-30 * 3600).formatted(.iso8601)
        let response = ObservationsResponse(
            resortSlug: "alta",
            resortName: "Alta",
            stations: [
                SnotelObservation(
                    stationId: "s1", stationName: "Atwater", network: "UDOT", elevationM: 2667,
                    observedAt: freshAt, snowDepthCm: 140, sweMm: 220, snow24hCm: 12, snow72hCm: 28, tempC: -6
                ),
                SnotelObservation(
                    stationId: "s2", stationName: "Collins", network: "MESOWEST", elevationM: 2945,
                    observedAt: staleAt, snowDepthCm: 160, sweMm: 250, snow24hCm: 0, snow72hCm: 5, tempC: -8
                ),
                SnotelObservation(
                    stationId: "s3", stationName: "Brighton", network: "SNOTEL", elevationM: 2669,
                    observedAt: freshAt, snowDepthCm: 130, sweMm: 200, snow24hCm: 10, snow72hCm: 22, tempC: -5
                )
            ],
            updatedAt: freshAt,
            unavailableStations: [UnavailableStation(stationId: "s0", stationName: "ExistingSilent")]
        )

        let filtered = response.keepingRecentReadings(now: Self.now)
        #expect(filtered.stations.map(\.stationId) == ["s1", "s3"])
        let unavailable = try #require(filtered.unavailableStations)
        #expect(unavailable.map(\.stationId) == ["s0", "s2"])
        #expect(filtered.silentStationsText == "No recent reading from ExistingSilent, Collins.")
    }

    // MARK: - Rankings

    private static func item(madeHoursAgo: Double?, stale: Bool?) throws -> CompareResortItem {
        let sample = try #require(CirqueFixtures.sampleCompareItems(
            resorts: try CirqueFixtures.loadResorts(), altaForecast: try CirqueFixtures.loadAltaForecast()
        ).first)
        var object = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(sample)) as? [String: Any]
        )
        object["generatedAt"] = madeHoursAgo.map { now.addingTimeInterval(-$0 * 3600).formatted(.iso8601) }
        object["stale"] = stale
        return try JSONDecoder().decode(
            CompareResortItem.self, from: JSONSerialization.data(withJSONObject: object)
        )
    }

    @Test("Rankings say how old their forecasts are and mark the old rows")
    func rankingAges() throws {
        let fresh = try Self.item(madeHoursAgo: 0.5, stale: false)
        let stale = try Self.item(madeHoursAgo: 5, stale: true)
        let unknown = try Self.item(madeHoursAgo: nil, stale: nil)
        #expect(RankingStatus.ageText([fresh, stale, unknown], now: Self.now) == "Forecasts made 30 min to 5 h ago")
        #expect(RankingStatus.ageText([fresh], now: Self.now) == "Forecasts made 30 min ago")
        #expect(RankingStatus.ageText([unknown], now: Self.now) == nil)
        #expect(RankingStatus.oldText(fresh, now: Self.now) == nil)
        #expect(RankingStatus.oldText(stale, now: Self.now) == "5 h old")
        #expect(RankingStatus.oldText(unknown, now: Self.now) == nil)
    }

    // MARK: - Track record

    @Test("The track record keeps the API's sentence and tells measured from estimated")
    func trackRecord() throws {
        let record = try CirqueFixtures.loadTrackRecord()
        #expect(record.headline == "3 of 4 snow days landed in the forecast range.")
        #expect(record.truth.observedLabel == "Measured")
        #expect(TrackRecordTruth.modelAnalysis.observedLabel == "Estimated")

        let day = try #require(record.days.first { $0.date == "2027-01-08" })
        #expect(day.shortDate(locale: Self.locale) == "Jan 8")
        #expect(
            day.summary(truth: .station, unit: .metric)
                == "Forecast 18.0 cm to 41.0 cm, expected 28.0 cm. Measured 33.0 cm, in the forecast range."
        )
    }

    @Test("A mountain without enough checked days has a sentence and no score")
    func trackRecordWithoutScore() throws {
        let json = """
        {"resortSlug":"alta","resortName":"Alta","timezone":"America/Denver","truth":"model_analysis",
         "truthNote":"Estimated.","headline":"Not enough checked forecasts yet.","score":null,"days":[]}
        """
        let record = try JSONDecoder().decode(TrackRecordResponse.self, from: Data(json.utf8))
        #expect(record.score == nil)
        #expect(record.days.isEmpty)
        #expect(record.headline == "Not enough checked forecasts yet.")
    }
}
