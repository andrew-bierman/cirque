import Foundation
import Testing
@testable import CirqueCore

@Suite("Powder alert notifications, presets & unit text formatting")
struct PowderAlertNotificationsTests {
    private let now = Date(timeIntervalSince1970: 1_765_500_000)

    private func makeMatch(
        slug: String = "alta",
        name: String = "Alta Ski Area",
        band: ElevationBandKey = .mid,
        snow24hCm: Double = 25.4,
        powderScore: Double = 9.0,
        headline: String = "20–30 cm storm above 2,600 m.",
        bestWindow: String = "Thu 06:00–11:00"
    ) -> PowderAlertMatch {
        PowderAlertMatch(
            rule: PowderAlertRule(
                resortSlug: slug,
                preferredBand: band,
                minSnow24hCm: 15,
                minPowderScore: 7.5
            ),
            resortSlug: slug,
            resortName: name,
            band: band,
            snow24hCm: snow24hCm,
            powderScore: powderScore,
            headline: headline,
            bestWindow: bestWindow
        )
    }

    @Test("Notification planner deduplicates multiple rules on the same resort and band")
    func deduplicatesSameResortAndBand() {
        let lower = makeMatch(snow24hCm: 20.0, powderScore: 8.2)
        let stronger = makeMatch(snow24hCm: 30.5, powderScore: 9.4)
        let summit = makeMatch(band: .summit, snow24hCm: 35.0, powderScore: 9.6)

        let plans = PowderAlertNotificationPlanner.plan(
            matches: [lower, stronger, summit],
            unit: .metric,
            lastNotifiedAt: [:],
            now: now
        )

        #expect(plans.count == 2)
        #expect(plans[0].band == .summit)
        #expect(plans[0].subtitle.contains("35.0 cm"))
        #expect(plans[1].band == .mid)
        #expect(plans[1].subtitle.contains("30.5 cm"))
        #expect(plans[0].deepLinkURLString == "cirque://resort/alta")
    }

    @Test("Notification planner formats imperial prose and respects cooldown windows")
    func respectsCooldownAndImperialFormatting() {
        let alta = makeMatch(slug: "alta", name: "Alta Ski Area", snow24hCm: 25.4, powderScore: 9.1)
        let snowbird = makeMatch(slug: "snowbird", name: "Snowbird", snow24hCm: 20.0, powderScore: 8.4)
        let altaKey = PowderAlertNotificationPlanner.cooldownKey(resortSlug: "alta", band: .mid)

        let activeHistory = [altaKey: now.addingTimeInterval(-2 * 3600)]
        let throttled = PowderAlertNotificationPlanner.plan(
            matches: [alta, snowbird],
            unit: .imperial,
            lastNotifiedAt: activeHistory,
            now: now
        )
        #expect(throttled.map(\.resortSlug) == ["snowbird"])
        #expect(throttled[0].subtitle.contains("7.9\""))
        #expect(throttled[0].body.contains("8–12\""))
        #expect(throttled[0].body.contains("ft"))

        let expiredHistory = [altaKey: now.addingTimeInterval(-PowderAlertNotificationPlanner.defaultCooldown - 1)]
        let unthrottled = PowderAlertNotificationPlanner.plan(
            matches: [alta],
            unit: .imperial,
            lastNotifiedAt: expiredHistory,
            now: now
        )
        #expect(unthrottled.map(\.resortSlug) == ["alta"])
    }

    @Test("Delivery history stamps new notifications and prunes entries past retention")
    func prunesStaleDeliveryHistory() {
        let staleDate = now.addingTimeInterval(-PowderAlertNotificationPlanner.maxHistoryAge - 60)
        let recentDate = now.addingTimeInterval(-3600)
        let updated = PowderAlertNotificationPlanner.recordingDeliveries(
            ["alta::mid"],
            into: ["stale::base": staleDate, "recent::summit": recentDate],
            now: now
        )

        #expect(updated["stale::base"] == nil)
        #expect(updated["recent::summit"] == recentDate)
        #expect(updated["alta::mid"] == now)
    }

    @Test("All storm presets stay within shared contract bounds")
    func presetsStayWithinContractBounds() {
        for preset in PowderAlertPreset.allCases {
            #expect(preset.minSnow24hCm >= PowderAlertContract.minSnow24hCm)
            #expect(preset.minSnow24hCm <= PowderAlertContract.maxSnow24hCm)
            #expect(preset.minPowderScore >= PowderAlertContract.minPowderScore)
            #expect(preset.minPowderScore <= PowderAlertContract.maxPowderScore)
            #expect(!preset.summary(unit: .imperial).isEmpty)
            #expect(!preset.summary(unit: .metric).isEmpty)
        }
    }

    @Test("CirqueUnits.formatText converts ranges and single values while fast-pathing non-metric prose")
    func formatTextWithPrecompiledRegexes() {
        #expect(CirqueUnits.formatText("Bluebird groomers all day.", unit: .imperial) == "Bluebird groomers all day.")
        #expect(CirqueUnits.formatText("20–30 cm above 2,600 m", unit: .metric) == "20–30 cm above 2,600 m")

        let imperial = CirqueUnits.formatText("Expect 15–30 cm above 2,600–3,000 m with 10 cm overnight at 2,500 m.", unit: .imperial)
        #expect(imperial.contains("6–12\""))
        #expect(imperial.contains("3.9\""))
        #expect(imperial.contains("ft"))
        #expect(!imperial.contains(" cm"))
    }

    @MainActor
    @Test("ResortStore updates alert rules in place and previews matching live forecasts")
    func storeUpdatesRuleAndPreviewsMatches() throws {
        let suiteName = "cirque.alert-editor-test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
            .appendingPathComponent("cirque-alert-editor-test-\(UUID().uuidString)", isDirectory: true)
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: cacheDirectory)
        }

        let store = ResortStore(
            defaults: defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirectory),
            localCache: SharingLocalCache.inMemory()
        )
        let original = PowderAlertRule(
            resortSlug: "alta",
            preferredBand: .mid,
            minSnow24hCm: 15.0,
            minPowderScore: 8.0,
            isEnabled: true
        )
        store.alertRules = [original]

        var edited = original
        edited.preferredBand = .summit
        edited.minSnow24hCm = 25.0
        edited.minPowderScore = 8.5
        store.updateAlertRule(edited)

        #expect(store.alertRules.count == 1)
        #expect(store.alertRules[0] == edited)

        // Bundled preview fixture is excluded from live alert preview counts.
        #expect(store.matchingForecastCount(for: PowderAlertRule(minSnow24hCm: 0, minPowderScore: 0)) == 0)

        // Once a live forecast is loaded, the preview count reflects matching rules immediately.
        let alta = try CirqueFixtures.loadAltaForecast()
        store.applySavedForecast(CachedForecastEntry(forecast: alta, cachedAt: now), for: "alta")
        #expect(store.matchingForecastCount(for: PowderAlertRule(minSnow24hCm: 0, minPowderScore: 0)) == 1)
        #expect(store.matchingForecastCount(for: PowderAlertRule(minSnow24hCm: 150, minPowderScore: 9.9)) == 0)
    }
}
