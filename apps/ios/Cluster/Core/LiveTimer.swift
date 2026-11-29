import ActivityKit
import Foundation

/// Keeps the time-tracking Live Activity in step with the server's active entry.
enum LiveTimer {
    static func sync(_ entry: TimeEntry?) async {
        let running = Activity<TimerAttributes>.activities
        guard let entry else {
            for activity in running { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        if running.contains(where: { $0.content.state.startedAt == entry.startedAt }) { return }
        for activity in running { await activity.end(nil, dismissalPolicy: .immediate) }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let attributes = TimerAttributes(title: entry.card?.title ?? entry.title ?? "Work session", project: entry.project?.name)
        _ = try? Activity.request(attributes: attributes, content: .init(state: .init(startedAt: entry.startedAt), staleDate: nil), pushType: nil)
    }
}
