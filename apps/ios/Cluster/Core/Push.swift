import UIKit
import UserNotifications

/// Where a tapped push should open, read from the payload the server sends.
struct PushTarget: Sendable, Equatable {
    var entityType: String?
    var entityId: String?
    var cardId: String?
    var projectId: String?
    var projectName: String?
    var actor: String?
    var title: String?

    init(entityType: String? = nil, entityId: String? = nil, cardId: String? = nil, projectId: String? = nil, projectName: String? = nil, actor: String? = nil, title: String? = nil) {
        self.entityType = entityType; self.entityId = entityId; self.cardId = cardId
        self.projectId = projectId; self.projectName = projectName; self.actor = actor; self.title = title
    }

    init(userInfo: [AnyHashable: Any]) {
        let cluster = userInfo["cluster"] as? [String: Any] ?? [:]
        let alert = (userInfo["aps"] as? [String: Any])?["alert"] as? [String: Any]
        self.init(entityType: cluster["entityType"] as? String, entityId: cluster["entityId"] as? String, cardId: cluster["cardId"] as? String,
                  projectId: cluster["projectId"] as? String, projectName: cluster["projectName"] as? String, actor: cluster["actor"] as? String,
                  title: alert?["title"] as? String)
    }

    /// The screen to open, or nil for the notification list.
    var route: Route? {
        if let id = entityId {
            switch entityType {
            case "chat_conversation": return .conversation(id: id, title: actor ?? "Chat")
            case "portal_request": return .ticket(id: id)
            case "studio_form": return .forms
            case "packet": return .packet(id: id, title: title ?? "Packet")
            case "library": return .libraryItem(id: id)
            case "contact": return .contact(id: id)
            case "youtube_channel", "daily_report": return .channel(id: id, title: "Channel")
            case "youtube_video": return .channelVideo(id: id, title: "Video")
            default: break
            }
        }
        if let card = cardId { return .card(id: card) }
        if let project = projectId { return .project(id: project, name: projectName ?? "Project") }
        return nil
    }
}

/// A route opened from outside the tabs, shown over them.
struct DeepLink: Identifiable {
    let id = UUID()
    let route: Route
}

/// Receives the device token and taps on notifications.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    @MainActor static weak var model: AppModel?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(NotificationActions.categories)
        return true
    }

    /// Home screen quick actions arrive through the scene; their type is a cluster:// link.
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let link = options.shortcutItem.flatMap({ URL(string: $0.type) }) {
            Task { @MainActor in AppDelegate.model?.open(url: link) }
        }
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = QuickActionSceneDelegate.self
        return configuration
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in await AppDelegate.model?.registerPush(token: token) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let content = response.notification.request.content
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier:
            let target = PushTarget(userInfo: content.userInfo)
            await MainActor.run { AppDelegate.model?.open(target) }
        case UNNotificationDismissActionIdentifier:
            break
        case let button:
            await NotificationActions.press(button, on: content, words: (response as? UNTextInputNotificationResponse)?.userText)
        }
    }
}

final class QuickActionSceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        guard let link = URL(string: shortcutItem.type) else { return false }
        await MainActor.run { AppDelegate.model?.open(url: link) }
        return true
    }
}

/// The lock screen's buttons: answer, approve, put off, or mark as read. They run
/// without opening the app, so they use the session it shares with its widgets.
enum NotificationActions {
    static let markRead = "read"
    static let later = "later"

    /// One set per kind; the server names the set and sends what each button does.
    static var categories: Set<UNNotificationCategory> {
        func button(_ id: String, _ title: String, _ symbol: String, _ options: UNNotificationActionOptions = [.authenticationRequired]) -> UNNotificationAction {
            UNNotificationAction(identifier: id, title: title, options: options, icon: UNNotificationActionIcon(systemImageName: symbol))
        }
        func words(_ id: String, _ title: String, _ symbol: String, send: String, hint: String) -> UNNotificationAction {
            UNTextInputNotificationAction(identifier: id, title: title, options: [.authenticationRequired], icon: UNNotificationActionIcon(systemImageName: symbol),
                                          textInputButtonTitle: send, textInputPlaceholder: hint)
        }
        let read = button(markRead, "Mark as Read", "checkmark", [])
        let wait = button(later, "Remind Me in an Hour", "clock", [])
        let approve = button("approve", "Approve", "checkmark.circle")
        func set(_ id: String, _ actions: [UNNotificationAction]) -> UNNotificationCategory {
            UNNotificationCategory(identifier: id, actions: actions, intentIdentifiers: [], options: [])
        }
        return [
            set("CLUSTER_CHAT", [words("reply", "Reply", "arrowshape.turn.up.left", send: "Send", hint: "Reply"), wait, read]),
            set("CLUSTER_REVIEW", [approve, words("changes", "Ask for Changes", "pencil", send: "Send", hint: "What should change?"), wait]),
            set("CLUSTER_APPROVAL", [approve, words("decline", "Decline", "xmark.circle", send: "Decline", hint: "Why?"), wait]),
            set("CLUSTER_INVITE", [button("going", "Going", "checkmark.circle"), button("maybe", "Maybe", "questionmark.circle"), button("decline", "Can't Go", "xmark.circle"), wait]),
            set("CLUSTER_NOTIFICATION", [wait, read]),
        ]
    }

    static func press(_ button: String, on content: UNNotificationContent, words: String?) async {
        let cluster = content.userInfo["cluster"] as? [String: Any] ?? [:]
        guard let id = cluster["id"] as? String, let api = SharedStore.load() else { return }
        do {
            switch button {
            case markRead: try await api.call("POST", "/api/notifications/read", ["ids": [id], "read": true])
            case later: try await api.call("POST", "/api/notifications/snooze", ["ids": [id], "until": ClusterDate.string(.now.addingTimeInterval(3600))])
            default:
                guard let action = (cluster["actions"] as? [[String: Any]])?.first(where: { $0["id"] as? String == button }),
                      let method = action["method"] as? String, let path = action["path"] as? String, path.hasPrefix("/api/") else { return }
                var body = action["body"] as? [String: Any] ?? [:]
                if let field = action["field"] as? String { body[field] = (words ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
                try await api.call(method, path, body)
                try? await api.call("POST", "/api/notifications/acknowledge", ["ids": [id], "acknowledged": true])
                try? await api.call("POST", "/api/notifications/read", ["ids": [id], "read": true])
            }
        } catch { await failed(content, error) }
        if let summary = try? await api.get("/api/notifications/summary", as: NotificationSummary.self) {
            try? await UNUserNotificationCenter.current().setBadgeCount(summary.summary.unread)
        }
    }

    /// The button has gone by the time the server answers, so a problem comes back as a notification that opens the same thing.
    private static func failed(_ original: UNNotificationContent, _ error: Error) async {
        let content = UNMutableNotificationContent()
        content.title = "That didn't go through"
        content.body = [original.title, error.localizedDescription].filter { !$0.isEmpty }.joined(separator: "\n")
        content.userInfo = original.userInfo
        content.sound = .default
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}
