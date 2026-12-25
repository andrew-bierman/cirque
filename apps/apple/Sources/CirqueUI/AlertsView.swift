import CirqueCore
import SwiftUI

public struct AlertsView: View {
    @Bindable private var store: ResortStore
    @State private var showingAddRule = false
    @State private var notificationAuthorized = false

    public init(store: ResortStore) {
        self.store = store
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                triggeredAlertsCard
                alertRulesCard
                notificationsCard
            }
            .padding()
        }
        .navigationTitle("Powder Alerts")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .automatic) {
                Button {
                    showingAddRule = true
                } label: {
                    Label("Add Rule", systemImage: "plus")
                }
            }
        }
        .sheet(isPresented: $showingAddRule) {
            AddAlertRuleSheet(store: store)
        }
    }

    private var triggeredAlertsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Triggered Alerts", systemImage: "bell.badge.fill")
                .font(.headline)

            if store.alertMatches.isEmpty {
                Text("No active forecasts exceed your alert thresholds.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(store.alertMatches) { match in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Label(match.resortName, systemImage: "snowflake")
                                .font(.headline)
                                .foregroundStyle(.cyan)
                            Spacer()
                            Text(store.formatSnow(match.snow24hCm))
                                .font(.subheadline.weight(.bold))
                        }
                        Text(match.headline)
                            .font(.subheadline)
                        Text("\(match.band.title) band • Powder Score \(String(format: "%.1f", match.powderScore)) • \(match.bestWindow)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private var alertRulesCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Alert Rules", systemImage: "slider.horizontal.3")
                .font(.headline)

            if store.alertRules.isEmpty {
                Text("No alert rules configured. Tap + to create one.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(store.alertRules) { rule in
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(ruleResortLabel(rule))
                                .font(.subheadline.weight(.semibold))
                            Text("\(rule.preferredBand.title) • ≥ \(store.formatSnow(rule.minSnow24hCm)) / 24h • Score ≥ \(String(format: "%.1f", rule.minPowderScore))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Toggle(
                            "Alert rule for \(ruleResortLabel(rule))",
                            isOn: Binding(
                                get: { rule.isEnabled },
                                set: { _ in store.toggleAlertRule(rule.id) }
                            )
                        )
                        .labelsHidden()

                        Button(role: .destructive) {
                            store.removeAlertRule(rule.id)
                        } label: {
                            Image(systemName: "trash")
                                .font(.subheadline)
                                .foregroundStyle(.red.opacity(0.85))
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Delete \(ruleResortLabel(rule)) Rule")
                    }
                    .padding(12)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private var notificationsCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Notifications", systemImage: "bell.and.waves.left.and.right")
                .font(.headline)

            Button {
                Task {
                    notificationAuthorized = await store.requestNotificationAuthorization()
                }
            } label: {
                Label(
                    notificationAuthorized ? "Local Powder Notifications Enabled" : "Enable Local Powder Notifications",
                    systemImage: notificationAuthorized ? "checkmark.circle.fill" : "bell.badge"
                )
            }
            .cirqueGlassButtonStyle(prominent: !notificationAuthorized)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func ruleResortLabel(_ rule: PowderAlertRule) -> String {
        guard let slug = rule.resortSlug, !slug.isEmpty else {
            return "Any Watched Resort"
        }
        return store.resorts.first(where: { $0.slug == slug })?.name ?? slug
    }
}

private struct AddAlertRuleSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: ResortStore

    @State private var selectedSlug: String = ""
    @State private var band: ElevationBandKey = .mid
    @State private var minSnowCm: Double = 15.0
    @State private var minScore: Double = 8.0

    var body: some View {
        NavigationStack {
            Form {
                Picker("Resort", selection: $selectedSlug) {
                    Text("Any Resort").tag("")
                    ForEach(store.resorts) { resort in
                        Text(resort.name).tag(resort.slug)
                    }
                }

                Picker("Elevation Band", selection: $band) {
                    ForEach(ElevationBandKey.allCases) { key in
                        Text(key.title).tag(key)
                    }
                }
                .pickerStyle(.segmented)

                VStack(alignment: .leading) {
                    Text("Min 24h Snowfall: \(store.formatSnow(minSnowCm))")
                    Slider(value: $minSnowCm, in: 5 ... 50, step: 2.5)
                }

                VStack(alignment: .leading) {
                    Text(String(format: "Min Powder Score: %.1f / 10", minScore))
                    Slider(value: $minScore, in: 5.0 ... 9.5, step: 0.5)
                }
            }
            .navigationTitle("New Powder Alert")
            #if os(macOS)
            .frame(minWidth: 380, minHeight: 280)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let rule = PowderAlertRule(
                            resortSlug: selectedSlug.isEmpty ? nil : selectedSlug,
                            preferredBand: band,
                            minSnow24hCm: minSnowCm,
                            minPowderScore: minScore,
                            isEnabled: true
                        )
                        store.addAlertRule(rule)
                        dismiss()
                    }
                }
            }
        }
    }
}
