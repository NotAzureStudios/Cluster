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
        let info = response.notification.request.content.userInfo
        let target = PushTarget(userInfo: info)
        switch response.actionIdentifier {
        case NotificationActions.reply:
            await NotificationActions.reply((response as? UNTextInputNotificationResponse)?.userText ?? "", to: target, notificationId: (info["cluster"] as? [String: Any])?["id"] as? String)
        case NotificationActions.markRead:
            await NotificationActions.markRead((info["cluster"] as? [String: Any])?["id"] as? String)
        case UNNotificationDismissActionIdentifier:
            break
        default:
            await MainActor.run { AppDelegate.model?.open(target) }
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

/// Reply and Mark as read on the lock screen. They run without opening the
/// app, so they use the session the app shares with its widgets.
enum NotificationActions {
    static let reply = "cluster.reply"
    static let markRead = "cluster.markRead"

    static var categories: Set<UNNotificationCategory> {
        let read = UNNotificationAction(identifier: markRead, title: "Mark as Read", options: [], icon: UNNotificationActionIcon(systemImageName: "checkmark"))
        let answer = UNTextInputNotificationAction(identifier: reply, title: "Reply", options: [.authenticationRequired],
                                                   icon: UNNotificationActionIcon(systemImageName: "arrowshape.turn.up.left"),
                                                   textInputButtonTitle: "Send", textInputPlaceholder: "Message")
        return [
            UNNotificationCategory(identifier: "CLUSTER_CHAT", actions: [answer, read], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "CLUSTER_NOTIFICATION", actions: [read], intentIdentifiers: [], options: []),
        ]
    }

    private static func api() -> ClusterAPI? {
        guard let session = SharedStore.load() else { return nil }
        return ClusterAPI(baseURL: session.server, cookies: session.cookies)
    }

    static func reply(_ text: String, to target: PushTarget, notificationId: String?) async {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, target.entityType == "chat_conversation", let conversation = target.entityId, let api = api() else { return }
        try? await api.call("POST", "/api/chat/conversations/\(conversation)/messages", ["body": body, "attachments": [Any](), "objects": [Any](), "priority": "normal"])
        try? await api.call("POST", "/api/chat/conversations/\(conversation)/read")
        await markRead(notificationId)
    }

    static func markRead(_ id: String?) async {
        guard let id, let api = api() else { return }
        try? await api.call("POST", "/api/notifications/read", ["ids": [id], "read": true])
        if let summary = try? await api.get("/api/notifications/summary", as: NotificationSummary.self) {
            try? await UNUserNotificationCenter.current().setBadgeCount(summary.summary.unread)
        }
    }
}
