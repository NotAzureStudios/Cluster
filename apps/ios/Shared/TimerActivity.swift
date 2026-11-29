import ActivityKit
import Foundation

/// The Live Activity for a running time-tracking session. The clock runs on
/// the device from `startedAt`, so it needs no updates while it counts.
struct TimerAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var startedAt: Date
    }
    var title: String
    var project: String?
}
