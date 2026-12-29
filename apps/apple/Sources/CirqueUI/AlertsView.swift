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
        List {
            triggeredAlertsSection
            alertRulesSection
            notificationsSection
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        #else
        .listStyle(.inset)
        #endif
        .navigationTitle("Powder Alerts")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .cirquePinnedTrailing) {
                Button("Add Rule", systemImage: "plus") {
                    showingAddRule = true
                }
            }
        }
        .sheet(isPresented: $showingAddRule) {
            AddAlertRuleSheet(store: store)
                .cirqueFormSheet()
        }
    }

    private var triggeredAlertsSection: some View {
        Section("Triggered Alerts") {
            if store.alertMatches.isEmpty {
                Text("No active forecasts exceed your alert thresholds.")
                    .foregroundStyle(.secondary)
            } else {
                ForEach(store.alertMatches) { match in
                    matchRow(match)
                }
            }
        }
    }

    private func matchRow(_ match: PowderAlertMatch) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Label(match.resortName, systemImage: "snowflake")
                    .font(.headline)
                Spacer()
                Text(store.formatSnow(match.snow24hCm))
                    .font(.headline)
            }
            Text(match.headline)
                .font(.subheadline)
            Text("\(match.band.title) band • Powder Score \(String(format: "%.1f", match.powderScore)) • \(match.bestWindow)")
                .font(.caption)
                .foregroundStyle(.secondary)
            if let oldText = store.oldForecastText(for: match.resortSlug) {
                Text(oldText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var alertRulesSection: some View {
        Section {
            if store.alertRules.isEmpty {
                Text("No alert rules configured. Tap + to create one.")
                    .foregroundStyle(.secondary)
            } else {
                ForEach(store.alertRules) { rule in
                    ruleRow(rule)
                }
                .onDelete { offsets in
                    deleteRules(at: offsets)
                }
            }
        } header: {
            Text("Alert Rules")
        } footer: {
            #if os(iOS)
            if !store.alertRules.isEmpty {
                Text("Swipe left on a rule to delete it.")
            }
            #endif
        }
    }

    private func ruleRow(_ rule: PowderAlertRule) -> some View {
        let resortLabel = ruleResortLabel(rule)
        let criteria = "\(rule.preferredBand.title) • ≥ \(store.formatSnow(rule.minSnow24hCm)) / 24h • Score ≥ \(String(format: "%.1f", rule.minPowderScore))"

        return HStack {
            Toggle(
                isOn: Binding(
                    get: { rule.isEnabled },
                    set: { _ in store.toggleAlertRule(rule.id) }
                )
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(resortLabel)
                    Text(criteria)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch)
            .accessibilityLabel("Alert rule for \(resortLabel)")
            .accessibilityCustomContent("Criteria", criteria, importance: .high)

            #if os(macOS)
            // Swipe to delete needs a trackpad, so macOS also gets a visible control.
            deleteButton(for: rule, resortLabel: resortLabel)
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .help("Delete Rule")
            #endif
        }
        .contextMenu {
            deleteButton(for: rule, resortLabel: resortLabel)
        }
    }

    private func deleteButton(for rule: PowderAlertRule, resortLabel: String) -> some View {
        Button(role: .destructive) {
            store.removeAlertRule(rule.id)
        } label: {
            Label("Delete Rule", systemImage: "trash")
        }
        .accessibilityLabel("Delete \(resortLabel) Rule")
    }

    private var notificationsSection: some View {
        Section("Notifications") {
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
        }
    }

    private func deleteRules(at offsets: IndexSet) {
        // Resolve ids first: each removal shifts the remaining offsets.
        let ids = offsets.map { store.alertRules[$0].id }
        for id in ids {
            store.removeAlertRule(id)
        }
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
                Section("Location") {
                    Picker("Resort", selection: $selectedSlug) {
                        Text("Any Resort").tag("")
                        ForEach(store.resorts) { resort in
                            Text(resort.name).tag(resort.slug)
                        }
                    }
                }

                Section("Elevation Band") {
                    Picker("Elevation Band", selection: $band) {
                        ForEach(ElevationBandKey.allCases) { key in
                            Text(key.title).tag(key)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                Section("Thresholds") {
                    VStack(alignment: .leading) {
                        LabeledContent("Min 24h Snowfall", value: store.formatSnow(minSnowCm))
                            .accessibilityHidden(true)
                        Slider(value: $minSnowCm, in: 5 ... 50, step: 2.5) {
                            Text("Min 24h Snowfall")
                        }
                        .labelsHidden()
                        .accessibilityValue(spokenSnowfall)
                    }

                    VStack(alignment: .leading) {
                        LabeledContent("Min Powder Score", value: String(format: "%.1f / 10", minScore))
                            .accessibilityHidden(true)
                        Slider(value: $minScore, in: 5.0 ... 9.5, step: 0.5) {
                            Text("Min Powder Score")
                        }
                        .labelsHidden()
                        .accessibilityValue(String(format: "%.1f out of 10", minScore))
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("New Powder Alert")
            #if os(macOS)
            .frame(minWidth: 420, minHeight: 400)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    cancelButton
                }
                ToolbarItem(placement: .confirmationAction) {
                    saveButton
                }
            }
        }
    }

    @ViewBuilder
    private var cancelButton: some View {
        #if os(iOS)
        if #available(iOS 26.0, *) {
            Button("Cancel", systemImage: "xmark") { dismiss() }
        } else {
            Button("Cancel") { dismiss() }
        }
        #else
        Button("Cancel") { dismiss() }
        #endif
    }

    @ViewBuilder
    private var saveButton: some View {
        #if os(iOS)
        if #available(iOS 26.0, *) {
            Button("Save", systemImage: "checkmark", action: saveRule)
        } else {
            Button("Save", action: saveRule)
        }
        #else
        Button("Save", action: saveRule)
        #endif
    }

    private func saveRule() {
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

    private var spokenSnowfall: String {
        let value = CirqueUnits.snowValue(minSnowCm, unit: store.unitSystem)
        let unitName = store.unitSystem == .imperial ? "inches" : "centimeters"
        return String(format: "%.1f", value) + " " + unitName
    }
}
