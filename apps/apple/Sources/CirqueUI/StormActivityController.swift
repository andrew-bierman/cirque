#if os(iOS)
import ActivityKit
import CirqueCore
import Foundation
import Observation
import SwiftUI

/// Starts, refreshes and ends the one storm Live Activity. The app drives every update; there is no push.
@MainActor
@Observable
final class StormActivityController {
    private(set) var running: StormActivityPlanner.Running?
    private(set) var isAvailable = false
    var requestError: String?

    @ObservationIgnored private var handle: ActivityHandle?
    @ObservationIgnored private var finishObserver: Task<Void, Never>?
    /// ActivityKit calls are chained so a slow update can never land after a newer one.
    @ObservationIgnored private var lastOperation: Task<Void, Never>?

    /// Picks up the Live Activities setting and any activity that outlived the previous launch.
    func syncWithSystem() {
        isAvailable = ActivityAuthorizationInfo().areActivitiesEnabled
        guard handle == nil else { return }

        let candidates = Activity<StormActivityAttributes>.activities
            .filter { $0.activityState == .active || $0.activityState == .stale }
            .sorted { $0.content.state.updatedAt > $1.content.state.updatedAt }
        guard let newest = candidates.first else { return }
        track(newest)
        endAll(exceptID: newest.id)
    }

    func follow(_ resort: Resort, state: StormActivityState) {
        do {
            let activity = try Activity.request(
                attributes: StormActivityAttributes(
                    resortSlug: resort.slug,
                    resortName: resort.name,
                    region: resort.region
                ),
                content: ActivityContent(state: state, staleDate: state.staleDate),
                pushType: nil
            )
            track(activity)
            // Ended only once the new one exists, so a failed request keeps the current storm.
            endAll(exceptID: activity.id)
        } catch {
            requestError = error.localizedDescription
        }
    }

    func update(to state: StormActivityState) {
        guard let handle, let running else { return }
        self.running = .init(slug: running.slug, state: state)
        enqueue { await handle.update(state) }
    }

    func stop() {
        guard let handle else { return }
        clear()
        enqueue { await handle.end() }
    }

    private func track(_ activity: Activity<StormActivityAttributes>) {
        let handle = ActivityHandle(activity: activity)
        self.handle = handle
        running = .init(slug: activity.attributes.resortSlug, state: activity.content.state)

        finishObserver?.cancel()
        finishObserver = Task { [weak self] in
            await handle.waitUntilFinished()
            guard !Task.isCancelled else { return }
            self?.clear()
        }
    }

    private func clear() {
        finishObserver?.cancel()
        finishObserver = nil
        handle = nil
        running = nil
    }

    private func endAll(exceptID id: String) {
        for activity in Activity<StormActivityAttributes>.activities where activity.id != id {
            let other = ActivityHandle(activity: activity)
            enqueue { await other.end() }
        }
    }

    private func enqueue(_ operation: @escaping @Sendable () async -> Void) {
        let previous = lastOperation
        lastOperation = Task {
            await previous?.value
            await operation()
        }
    }
}

/// `Activity` may be used from any thread, but not every supported SDK declares it `Sendable`.
private struct ActivityHandle: @unchecked Sendable {
    let activity: Activity<StormActivityAttributes>

    func update(_ state: StormActivityState) async {
        await activity.update(ActivityContent(state: state, staleDate: state.staleDate))
    }

    func end() async {
        await activity.end(nil, dismissalPolicy: .immediate)
    }

    /// Returns when the user dismisses the activity or the system ends it.
    func waitUntilFinished() async {
        for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
            return
        }
    }
}

struct FollowStormButton: View {
    let store: ResortStore
    let controller: StormActivityController

    private var isFollowing: Bool {
        guard let resort = store.followableResort else { return false }
        return controller.running?.slug == resort.slug
    }

    private var canFollow: Bool {
        guard let resort = store.followableResort else { return false }
        return store.hasLiveForecast(for: resort.slug)
    }

    var body: some View {
        let title = isFollowing ? "Stop Following Storm" : "Follow Storm"
        let icon = isFollowing ? "pin.fill" : "pin"
        Button(title, systemImage: icon, action: toggle)
            .disabled(!isFollowing && !canFollow)
            .sensoryFeedback(.impact(flexibility: .soft), trigger: isFollowing)
            .accessibilityIdentifier("follow-storm-button")
    }

    private func toggle() {
        if isFollowing {
            controller.stop()
            return
        }
        guard let resort = store.followableResort,
              let state = StormActivityPlanner.initialState(
                  slug: resort.slug,
                  forecast: store.forecasts[resort.slug],
                  isLive: store.hasLiveForecast(for: resort.slug),
                  band: store.selectedBand,
                  unitSystem: store.unitSystem,
                  now: Date()
              ) else { return }
        controller.follow(resort, state: state)
    }
}

/// Keeps the running activity in step with the store and makes the controller available to child views.
struct StormActivityModifier: ViewModifier {
    let store: ResortStore
    @State private var controller = StormActivityController()
    @Environment(\.scenePhase) private var scenePhase

    private var pendingUpdate: StormActivityState? {
        guard let running = controller.running else { return nil }
        return StormActivityPlanner.updatedState(
            for: running,
            forecast: store.forecasts[running.slug],
            isLive: store.hasLiveForecast(for: running.slug),
            unitSystem: store.unitSystem
        )
    }

    func body(content: Content) -> some View {
        content
            .environment(controller)
            .onChange(of: pendingUpdate, initial: true) { _, state in
                if let state {
                    controller.update(to: state)
                }
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                guard phase == .active else { return }
                controller.syncWithSystem()
                guard let running = controller.running,
                      StormActivityPlanner.needsRefetch(running, now: Date()) else { return }
                Task { await store.refreshForecast(for: running.slug) }
            }
            .alert(
                "Couldn't Follow Storm",
                isPresented: Binding(
                    get: { controller.requestError != nil },
                    set: { if !$0 { controller.requestError = nil } }
                )
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(controller.requestError ?? "")
            }
    }
}
#endif
