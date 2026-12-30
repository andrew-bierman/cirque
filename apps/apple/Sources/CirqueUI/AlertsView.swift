import CirqueCore
import SwiftUI

public struct AlertsView: View {
    @Bindable private var store: ResortStore
    private let onSelectResort: ((String, ElevationBandKey?) -> Void)?
    @State private var showingAddRule = false
    @State private var editingRule: PowderAlertRule?

    public init(
        store: ResortStore,
        onSelectResort: ((String, ElevationBandKey?) -> Void)? = nil
    ) {
        self.store = store
        self.onSelectResort = onSelectResort
    }

    public var body: some View {
        let matches = store.alertMatches
        let now = Date()

        List {
            triggeredAlertsSection(matches: matches, now: now)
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
        .task {
            await store.refreshNotificationAuthorizationState()
        }
        .sheet(isPresented: $showingAddRule) {
            AlertRuleEditorSheet(store: store, existingRule: nil)
                .cirqueFormSheet()
        }
        .sheet(item: $editingRule) { rule in
            AlertRuleEditorSheet(store: store, existingRule: rule)
                .cirqueFormSheet()
        }
        .sensoryFeedback(.selection, trigger: store.alertRules)
    }

    private func triggeredAlertsSection(matches: [PowderAlertMatch], now: Date) -> some View {
        Section {
            if matches.isEmpty {
                Label(
                    "No active forecasts exceed your alert thresholds.",
                    systemImage: "snowflake.slash"
                )
                .font(.subheadline)
                .foregroundStyle(.secondary)
            } else {
                ForEach(matches) { match in
                    triggeredMatchView(match, now: now)
                }
            }
        } header: {
            HStack {
                Text("Triggered Alerts")
                Spacer()
                if !matches.isEmpty {
                    Text("\(matches.count) active")
                        .foregroundStyle(.cyan)
                }
            }
        }
    }

    @ViewBuilder
    private func triggeredMatchView(_ match: PowderAlertMatch, now: Date) -> some View {
        let row = TriggeredAlertMatchRow(
            resortName: match.resortName,
            snowText: store.formatSnow(match.snow24hCm),
            headline: CirqueUnits.formatText(match.headline, unit: store.unitSystem),
            bandTitle: match.band.title,
            scoreText: String(format: "%.1f", match.powderScore),
            bestWindow: CirqueUnits.formatText(match.bestWindow, unit: store.unitSystem),
            oldText: store.oldForecastText(for: match.resortSlug, now: now),
            showsDisclosure: onSelectResort != nil
        )
        if let onSelectResort {
            Button {
                onSelectResort(match.resortSlug, match.band)
            } label: {
                row.equatable()
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("triggered-alert-\(match.resortSlug)-\(match.band.rawValue)")
            .accessibilityHint("Opens \(match.resortName) forecast at the \(match.band.title) elevation band")
        } else {
            row.equatable()
                .accessibilityIdentifier("triggered-alert-\(match.resortSlug)-\(match.band.rawValue)")
        }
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
            HStack {
                Text("Alert Rules")
                Spacer()
                let enabledCount = store.alertRules.count(where: \.isEnabled)
                if !store.alertRules.isEmpty {
                    Text("\(enabledCount)/\(store.alertRules.count) enabled")
                }
            }
        } footer: {
            #if os(iOS)
            if !store.alertRules.isEmpty {
                Text("Swipe left to delete, swipe right or tap sliders to edit thresholds.")
            }
            #else
            if !store.alertRules.isEmpty {
                Text("Click the slider button or right-click a rule to edit thresholds.")
            }
            #endif
        }
    }

    private func ruleRow(_ rule: PowderAlertRule) -> some View {
        let resortLabel = ruleResortLabel(rule)
        let criteria = "\(rule.preferredBand.title) • ≥ \(store.formatSnow(rule.minSnow24hCm)) / 24h • Score ≥ \(String(format: "%.1f", rule.minPowderScore))"

        return HStack(spacing: 10) {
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

            Button {
                editingRule = rule
            } label: {
                Label("Edit Rule", systemImage: "slider.horizontal.3")
                    .labelStyle(.iconOnly)
            }
            .buttonStyle(.borderless)
            .foregroundStyle(.secondary)
            .accessibilityLabel("Edit \(resortLabel) Rule")
            #if os(macOS)
            .help("Edit Rule")
            #endif

            #if os(macOS)
            // Swipe to delete needs a trackpad, so macOS also gets a visible control.
            deleteButton(for: rule, resortLabel: resortLabel)
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .help("Delete Rule")
            #endif
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                editingRule = rule
            } label: {
                Label("Edit", systemImage: "slider.horizontal.3")
            }
            .tint(.cyan)
        }
        .contextMenu {
            Button {
                editingRule = rule
            } label: {
                Label("Edit Rule", systemImage: "slider.horizontal.3")
            }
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
        Section {
            switch store.notificationAuthorizationState {
            case .authorized:
                Label("Local Powder Notifications Enabled", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
            case .denied:
                Label("Notifications Disabled in System Settings", systemImage: "bell.slash")
                    .foregroundStyle(.orange)
            case .notDetermined, .unknown:
                Button {
                    Task {
                        _ = await store.requestNotificationAuthorization()
                    }
                } label: {
                    Label("Enable Local Powder Notifications", systemImage: "bell.badge")
                }
            }
        } header: {
            Text("Notifications")
        } footer: {
            switch store.notificationAuthorizationState {
            case .authorized:
                Text("Cirque sends local notifications when live forecasts cross your thresholds, throttled to once every 6 hours per resort.")
            case .denied:
                Text("Allow notifications for Cirque in System Settings to receive storm alerts when fresh forecasts arrive.")
            case .notDetermined, .unknown:
                Text("Get notified automatically when live forecast refreshes trigger any enabled alert rule.")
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
        return store.resort(for: slug)?.name ?? slug
    }
}

private struct TriggeredAlertMatchRow: View, Equatable {
    let resortName: String
    let snowText: String
    let headline: String
    let bandTitle: String
    let scoreText: String
    let bestWindow: String
    let oldText: String?
    let showsDisclosure: Bool

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Label(resortName, systemImage: "snowflake")
                        .font(.headline)
                        .lineLimit(1)
                    Spacer()
                    Text(snowText)
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .padding(.horizontal, 9)
                        .padding(.vertical, 3)
                        .cirqueGlassSurface(in: Capsule(), tint: .cyan)
                        .foregroundStyle(.cyan)
                }

                Text(headline)
                    .font(.subheadline)
                    .foregroundStyle(.primary)

                HStack(spacing: 6) {
                    Text("\(bandTitle) band")
                    Text("•")
                    Text("Score \(scoreText)")
                    if !bestWindow.isEmpty {
                        Text("•")
                        Text(bestWindow)
                            .lineLimit(1)
                    }
                }
                .font(.caption)
                .foregroundStyle(.secondary)

                if let oldText {
                    Label(oldText, systemImage: "clock.arrow.circlepath")
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }

            if showsDisclosure {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

private struct AlertRuleEditorSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: ResortStore
    private let existingRule: PowderAlertRule?

    @State private var selectedSlug: String
    @State private var band: ElevationBandKey
    @State private var minSnowCm: Double
    @State private var minScore: Double

    init(store: ResortStore, existingRule: PowderAlertRule?) {
        self.store = store
        self.existingRule = existingRule
        _selectedSlug = State(initialValue: existingRule?.resortSlug ?? "")
        _band = State(initialValue: existingRule?.preferredBand ?? .mid)
        _minSnowCm = State(initialValue: existingRule?.minSnow24hCm ?? 15.0)
        _minScore = State(initialValue: existingRule?.minPowderScore ?? 8.0)
    }

    private var candidateRule: PowderAlertRule {
        PowderAlertRule(
            id: existingRule?.id ?? UUID(),
            resortSlug: selectedSlug.isEmpty ? nil : selectedSlug,
            preferredBand: band,
            minSnow24hCm: minSnowCm,
            minPowderScore: minScore,
            isEnabled: existingRule?.isEnabled ?? true
        )
    }

    private var matchingLiveForecastCount: Int {
        store.matchingForecastCount(for: candidateRule)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Storm Presets") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        CirqueGlassContainer(spacing: 8) {
                            HStack(spacing: 8) {
                                ForEach(PowderAlertPreset.allCases) { preset in
                                    presetButton(preset)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                    .sensoryFeedback(.selection, trigger: activePresetID)
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                }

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

                Section {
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
                } header: {
                    Text("Thresholds")
                } footer: {
                    if matchingLiveForecastCount > 0 {
                        let noun = matchingLiveForecastCount == 1 ? "resort" : "resorts"
                        Text("Matches \(matchingLiveForecastCount) loaded live \(noun) right now.")
                            .foregroundStyle(.cyan)
                    } else {
                        Text("No loaded live forecasts match these thresholds yet.")
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(existingRule == nil ? "New Powder Alert" : "Edit Powder Alert")
            #if os(macOS)
            .frame(minWidth: 440, minHeight: 460)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", systemImage: "checkmark", action: saveRule)
                }
            }
        }
    }

    private var activePresetID: PowderAlertPreset.ID? {
        PowderAlertPreset.allCases.first { preset in
            band == preset.band
                && minSnowCm == preset.minSnow24hCm
                && minScore == preset.minPowderScore
        }?.id
    }

    private func presetButton(_ preset: PowderAlertPreset) -> some View {
        let isActive = band == preset.band
            && minSnowCm == preset.minSnow24hCm
            && minScore == preset.minPowderScore

        return Button {
            withAnimation(reduceMotion ? nil : .snappy) {
                band = preset.band
                minSnowCm = preset.minSnow24hCm
                minScore = preset.minPowderScore
            }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Label(preset.title, systemImage: preset.systemImage)
                    .font(.caption.weight(.semibold))
                Text(preset.summary(unit: store.unitSystem))
                    .font(.caption2)
                    .foregroundStyle(isActive ? .cyan : .secondary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .cirqueGlassSurface(
                in: RoundedRectangle(cornerRadius: 12, style: .continuous),
                tint: isActive ? .cyan : nil,
                interactive: true
            )
            .foregroundStyle(isActive ? .cyan : .primary)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isActive ? .isSelected : [])
    }

    private func saveRule() {
        let rule = candidateRule
        if existingRule != nil {
            store.updateAlertRule(rule)
        } else {
            store.addAlertRule(rule)
        }
        dismiss()
    }

    private var spokenSnowfall: String {
        let value = CirqueUnits.snowValue(minSnowCm, unit: store.unitSystem)
        let unitName = store.unitSystem == .imperial ? "inches" : "centimeters"
        return String(format: "%.1f", value) + " " + unitName
    }
}
