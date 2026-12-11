import ActivityKit
import Foundation

/// A meeting countdown, started by the server 15 minutes before an event
/// (push-to-start), switched to "live" at the start and ended afterwards.
/// The server encodes these field names and dates (seconds since 2001).
struct MeetingAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var startsAt: Date
        var endsAt: Date
        /// "upcoming", "live" or "ended".
        var phase: String
    }
    /// The server's id for this activity, used to report its update token.
    var key: String
    var title: String
    var location: String?
    var joinURL: String?
    var project: String?
}
