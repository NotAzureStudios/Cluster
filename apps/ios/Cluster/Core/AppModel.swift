import ActivityKit
import Foundation
import Observation
import UIKit
import UserNotifications
import WidgetKit

struct LiveEntry: Identifiable {
    let id: Int
    let event: ChatLiveEvent
}

struct MFAChallenge: Equatable {
    let token: String
    let recoveryAvailable: Bool
    /// The studio requires a passkey or security key.
    let passkeyOnly: Bool
    /// Present when one of the account's passkeys can finish sign-in.
    let passkey: Passkeys.Request?
}

@Observable @MainActor
final class AppModel {
    enum Phase: Equatable {
        case launching, connect, signIn, ready
        case mfa(MFAChallenge)
        case blocked(String)
    }

    var phase: Phase = .launching {
        // A link that arrived during launch (quick action, widget) opens once signed in.
        didSet {
            guard phase == .ready else { session?.cancel(); session = nil; return }
            if let link = pendingLink { pendingLink = nil; open(url: link) }
        }
    }
    private var pendingLink: URL?
    /// A tab a link or shortcut asked for, until a window opens it.
    var tab: String?
    /// The live connection, presence and push, shared by every window while signed in.
    private var session: Task<Void, Never>?
    var user: User?
    private(set) var api: ClusterAPI?

    // Badges and live updates while signed in.
    var chatUnread = 0
    var ticketsWaiting = 0
    /// Bugs and ideas that wait before players see them.
    var ticketsHeld = 0
    /// Tickets are only for people with the Tickets tool; the row hides otherwise.
    var ticketsAvailable = false
    /// Chat events from the live stream, newest last. Views remember the last id they handled.
    private(set) var chatLog: [LiveEntry] = []
    /// The server's presence answer from the last heartbeat, by person id.
    private var presenceByPerson: [String: String] = [:]
    private var presenceAt: Date?
    /// Bumped when tickets or notifications change, so open screens can reload.
    private(set) var ticketsChanged = 0
    private(set) var notificationsChanged = 0
    private var liveSequence = 0

    /// The server can't be reached: screens show the last copy, and changes wait.
    private(set) var offline = false
    private(set) var waiting: [OfflineStore.Waiting] = []
    /// Bumped when the server is back and has what waited, so open screens reload.
    private(set) var cameBack = 0
    /// A screen opened from a notification, until a window shows it over its tabs.
    var deepLink: DeepLink?
    private let pushTokenKey = "cluster.pushToken"

    private let serverKey = SharedStore.serverKey
    private let recentKey = "cluster.recent"

    /// Views below the tab bar exist only once signed in.
    var client: ClusterAPI { api! }
    var serverHost: String { api?.baseURL.host ?? "" }
    var serverBaseURL: URL? { api?.baseURL }
    /// The studio this server belongs to, shown beside Cluster's logo.
    private(set) var studio: StudioBrand?
    var studioLogoURL: URL? {
        guard let path = studio?.studioLogoUrl, let api else { return nil }
        return path.hasPrefix("/") ? URL(string: path, relativeTo: api.baseURL)?.absoluteURL : URL(string: path)
    }
    var recentServers: [String] { UserDefaults.standard.stringArray(forKey: recentKey) ?? [] }

    func start() async {
        #if DEBUG
        if Demo.isOn {
            use(Demo.url)
            await restoreSession()
            return
        }
        #endif
        guard let url = SharedStore.serverURL else {
            phase = .connect
            return
        }
        use(url)
        await restoreSession()
    }

    func connect(to input: String) async throws {
        let url = try ClusterAPI.normalize(input)
        try await ClusterAPI.probe(url)
        UserDefaults.standard.set(url.absoluteString, forKey: serverKey)
        let recent = [url.absoluteString] + recentServers.filter { $0 != url.absoluteString }
        UserDefaults.standard.set(Array(recent.prefix(4)), forKey: recentKey)
        use(url)
        await restoreSession()
    }

    func signIn(username: String, password: String, rememberFace: Bool) async throws {
        let result = try await client.call("POST", "/api/auth/login", ["identifier": username, "password": password], as: LoginResponse.self)
        if result.mfaRequired == true, let token = result.challenge {
            phase = .mfa(MFAChallenge(token: token, recoveryAvailable: result.recoveryAvailable == true,
                                      passkeyOnly: (result.minimumFactorStrength ?? "mfa") != "mfa",
                                      passkey: result.passkeyAvailable == true ? result.passkeyPublicKey : nil))
            return
        }
        try accept(result)
        if rememberFace, phase == .ready, let api { try? await FaceUnlock.enable(api, password: password) }
    }

    /// Signs in with Face ID, on a phone that turned it on.
    func signInWithFace() async throws { try accept(try await FaceUnlock.signIn(client)) }
    /// Someone who just signed out doesn't want Face ID to bring them straight back.
    private(set) var signedOutByHand = false

    /// Signs in with a passkey alone, no username or password.
    func signInWithPasskey() async throws {
        struct Start: Decodable { let challenge: String; let publicKey: Passkeys.Request }
        let start = try await client.call("POST", "/api/auth/passkeys/login/start", [String: String](), as: Start.self)
        let credential = try await Passkeys.assert(start.publicKey, host: serverHost)
        try accept(try await client.call("POST", "/api/auth/passkeys/login/verify", ["challenge": start.challenge, "credential": credential], as: LoginResponse.self))
    }

    /// Finishes two-step sign-in with a passkey.
    func verifyWithPasskey(_ challenge: MFAChallenge) async throws {
        guard let request = challenge.passkey else { return }
        let credential = try await Passkeys.assert(request, host: serverHost)
        try accept(try await client.call("POST", "/api/auth/mfa/passkeys/challenge", ["challenge": challenge.token, "credential": credential], as: LoginResponse.self))
    }

    func verify(_ challenge: MFAChallenge, code: String, recovery: Bool) async throws {
        let body: [String: Any] = ["challenge": challenge.token, (recovery ? "recoveryCode" : "code"): code]
        try accept(try await client.call("POST", "/api/auth/mfa/challenge", body, as: LoginResponse.self))
    }

    func refreshUser() async {
        if let me = try? await api?.get("/api/me", as: MeResponse.self) { user = me.user }
    }

    /// Keeps the widgets' copy of the session current (cookies can rotate).
    func shareSession() { if phase == .ready { SharedStore.save(server: api?.baseURL) } }

    func signOut() async {
        if let token = UserDefaults.standard.string(forKey: pushTokenKey) {
            try? await api?.call("DELETE", "/api/me/push-devices/\(token)")
        }
        for activity in Activity<MeetingAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
        try? await api?.call("POST", "/api/auth/logout")
        signedOutByHand = true
        endSession()
    }

    func switchServer() async {
        await signOut()
        UserDefaults.standard.removeObject(forKey: serverKey)
        api = nil
        phase = .connect
    }

    /// Asks once for permission, then registers with Apple on every launch
    /// (the token can change). The token reaches the server in `registerPush`.
    func enablePush() async {
        #if DEBUG
        if Demo.isOn { return }
        #endif
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            guard (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true else { return }
        } else if settings.authorizationStatus == .denied {
            return
        }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func registerPush(token: String) async {
        UserDefaults.standard.set(token, forKey: pushTokenKey)
        guard phase == .ready, let api else { return }
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        var body: [String: Any] = ["token": token, "environment": environment, "bundleId": Bundle.main.bundleIdentifier ?? "", "deviceName": UIDevice.current.name]
        if let start = UserDefaults.standard.string(forKey: liveStartTokenKey) { body["liveActivityToken"] = start }
        // Lets the server fill in its push setup, so an admin only adds the .p8.
        if let team = Bundle.main.object(forInfoDictionaryKey: "ClusterTeamID") as? String, team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil {
            body["teamId"] = team
        }
        try? await api.call("POST", "/api/me/push-devices", body)
    }

    private let liveStartTokenKey = "cluster.liveActivityStartToken"

    /// Hands ActivityKit's tokens to the server: the push-to-start token lets it
    /// start meeting countdowns, each activity's own token lets it update and end them.
    func watchLiveActivities() async {
        #if DEBUG
        if Demo.isOn { return }
        #endif
        let hex = { (data: Data) in data.map { String(format: "%02x", $0) }.joined() }
        await withTaskGroup(of: Void.self) { group in
            if #available(iOS 17.2, *) {
                group.addTask { @MainActor in
                    for await data in Activity<MeetingAttributes>.pushToStartTokenUpdates {
                        UserDefaults.standard.set(hex(data), forKey: self.liveStartTokenKey)
                        if let token = UserDefaults.standard.string(forKey: self.pushTokenKey) { await self.registerPush(token: token) }
                    }
                }
            }
            group.addTask { @MainActor in
                for activity in Activity<MeetingAttributes>.activities { self.reportToken(of: activity) }
                for await activity in Activity<MeetingAttributes>.activityUpdates { self.reportToken(of: activity) }
            }
        }
    }

    private func reportToken(of activity: Activity<MeetingAttributes>) {
        let key = activity.attributes.key
        Task { @MainActor in
            for await data in activity.pushTokenUpdates {
                let token = data.map { String(format: "%02x", $0) }.joined()
                try? await api?.call("POST", "/api/me/live-activities/\(key)/token", ["token": token])
            }
        }
    }

    /// `cluster://` links from widgets, Live Activities, controls and shortcuts.
    func open(url: URL) {
        guard url.scheme == "cluster" else { return }
        guard phase == .ready else { pendingLink = url; return }
        let id = url.pathComponents.dropFirst().first
        switch (url.host ?? "", id) {
        case ("tasks", _): tab = "tasks"
        case ("time", _): tab = "home"
        case ("calendar", _): tab = "tasks"; calendarRequested = true
        case ("inbox", _), ("notification", _): deepLink = DeepLink(route: .notifications)
        case let ("chat", id?): deepLink = DeepLink(route: .conversation(id: id, title: "Chat"))
        case ("chat", nil): tab = "chat"
        case let ("library", id?): deepLink = DeepLink(route: .libraryItem(id: id))
        case ("library", nil): tab = "library"
        case ("announcements", _): deepLink = DeepLink(route: .announcements)
        case ("search", _):
            pendingSearch = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value
            deepLink = DeepLink(route: .search)
        case ("clock", _): Task { _ = try? await toggleClock() }
        case ("inventory", _): deepLink = DeepLink(route: .inventory)
        case let ("asset", id?): deepLink = DeepLink(route: .asset(id: id))
        case ("scan", _): tab = "home"; scanRequested = true
        case ("note", _): tab = "library"; newNoteRequested = true
        case ("status", _):
            // Server health lives in Admin on the web.
            if let base = api?.baseURL, let page = URL(string: "\(base.absoluteString)/#admin") { UIApplication.shared.open(page) }
        default: tab = "home"
        }
    }

    /// Clocks in or out from Siri, a control or a widget. With Face ID on it
    /// happens right away; otherwise Home opens the clock sheet for the PIN.
    func toggleClock() async throws -> String {
        guard phase == .ready, let api else { throw IntentFailure.signedOut }
        let active = try await api.get("/api/time/active", as: ActiveTime.self).active
        guard FaceUnlock.isOn(api) else {
            tab = "home"
            clockRequested = true
            return active == nil ? "Enter your PIN to clock in." : "Enter your PIN to clock out."
        }
        let proof = try await FaceUnlock.proof(api, purpose: active == nil ? "clock_in" : "clock_out", reason: active == nil ? "Clock in" : "Clock out")
        if active == nil {
            try await api.call("POST", "/api/time/start", ["title": "Work session", "pin": proof, "timezone": TimeZone.current.identifier])
        } else {
            try await api.call("POST", "/api/time/stop", ["pin": proof])
        }
        let now = try? await api.get("/api/time/active", as: ActiveTime.self)
        await LiveTimer.sync(now?.active)
        WidgetCenter.shared.reloadAllTimelines()
        if #available(iOS 18.0, *) { ControlCenter.shared.reloadAllControls() }
        clockChanged += 1
        return active == nil ? "Clocked in." : "Clocked out."
    }

    /// One-shot requests from links, read and cleared by the screen that acts on them.
    var clockRequested = false
    var clockChanged = 0
    var pendingSearch: String?
    var calendarRequested = false
    var scanRequested = false
    var newNoteRequested = false

    func open(_ target: PushTarget) {
        guard phase == .ready else { return }
        deepLink = DeepLink(route: target.route ?? .notifications)
    }

    /// Chat and ticket badges for the tab bar and the Chat list, and the app icon's unread count.
    func refreshBadges() async {
        guard phase == .ready, let api else { return }
        if let chat = try? await api.get("/api/chat/summary", as: ChatSummary.self) { if chatUnread != chat.total { chatUnread = chat.total } }
        if let summary = try? await api.get("/api/notifications/summary", as: NotificationSummary.self) {
            // Not waited for: without permission to show badges this can never answer.
            Task { try? await UNUserNotificationCenter.current().setBadgeCount(summary.summary.unread) }
        }
        do {
            let tickets = try await api.get("/api/studio/tickets/summary", as: TicketSummary.self)
            // Setting the same value would still redraw the tab bar.
            if !ticketsAvailable { ticketsAvailable = true }
            if ticketsWaiting != tickets.total { ticketsWaiting = tickets.total }
            if ticketsHeld != tickets.held ?? 0 { ticketsHeld = tickets.held ?? 0 }
        } catch {
            if (error as? APIError)?.status == 403, ticketsAvailable { ticketsAvailable = false; ticketsWaiting = 0 }
        }
    }

    /// Keeps one connection to the server's live stream while signed in, and
    /// reconnects with a growing delay when it drops.
    /// Who is actually connected. Only the server knows: it counts someone as
    /// connected while their heartbeat is under 150 seconds old. A stale or missing
    /// answer proves nothing, so it reads as offline.
    func presence(of personId: String) -> String {
        guard let presenceAt, Date().timeIntervalSince(presenceAt) <= 150 else { return "offline" }
        return presenceByPerson[personId] ?? "offline"
    }

    /// Tells the server this phone is connected and takes back everyone's presence.
    func heartbeat() async {
        struct Reply: Decodable { struct Snapshot: Decodable { struct Entry: Decodable { let id: String; let presence: String }; let people: [Entry] }; let presence: Snapshot }
        guard phase == .ready, let api, let reply = try? await api.call("POST", "/api/me/heartbeat", [String: String](), as: Reply.self) else { return }
        presenceByPerson = Dictionary(reply.presence.people.map { ($0.id, $0.presence) }, uniquingKeysWith: { first, _ in first })
        presenceAt = Date()
    }

    /// One heartbeat a minute while signed in and open. iOS suspends the app in the
    /// background, so the heartbeats stop and others see you go offline.
    func keepPresence() async {
        #if DEBUG
        if Demo.isOn { return }
        #endif
        while !Task.isCancelled, phase == .ready {
            await heartbeat()
            try? await Task.sleep(for: .seconds(60))
        }
    }

    func startSession() {
        guard session == nil else { return }
        session = Task {
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await self.runLive() }
                group.addTask { await self.refreshBadges() }
                group.addTask { await self.keepPresence() }
                group.addTask { await self.watchConnection() }
                group.addTask { await self.enablePush() }
                group.addTask { await self.watchLiveActivities() }
            }
        }
    }

    private func runLive() async {
        #if DEBUG
        if Demo.isOn { return }
        #endif
        var delay: Double = 2
        while !Task.isCancelled, phase == .ready, let api {
            do {
                let bytes = try await api.stream("/api/notifications/stream")
                delay = 2
                await refreshBadges()
                var event = "message"
                // One "event:" line, then one "data:" line per frame.
                for try await line in bytes.lines {
                    if line.hasPrefix("event:") {
                        event = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
                    } else if line.hasPrefix("data:") {
                        handleLive(event, Data(line.dropFirst(5).trimmingCharacters(in: .whitespaces).utf8))
                        event = "message"
                    }
                }
            } catch is CancellationError {
                return
            } catch {}
            try? await Task.sleep(for: .seconds(delay))
            delay = min(delay * 2, 60)
        }
    }

    private func handleLive(_ event: String, _ data: Data) {
        switch event {
        case "chat":
            guard let value = try? JSONDecoder.cluster.decode(ChatLiveEvent.self, from: data) else { return }
            liveSequence += 1
            chatLog.append(LiveEntry(id: liveSequence, event: value))
            if chatLog.count > 200 { chatLog.removeFirst(chatLog.count - 200) }
            if ["message", "updated", "read", "conversation"].contains(value.kind) { Task { await refreshBadges() } }
        case "tickets":
            ticketsChanged += 1
            Task { await refreshBadges() }
        case "notification":
            notificationsChanged += 1
            Task { await refreshBadges() }
        default:
            break
        }
    }

    /// Follows the connection while signed in, and sends what waited.
    private func watchConnection() async {
        await sendWaiting()
        while !Task.isCancelled, phase == .ready {
            try? await Task.sleep(for: .seconds(offline ? 10 : 30))
            // Any answer marks the server as reachable again.
            if offline { await refreshUser() }
            refreshWaiting()
        }
    }

    private func reached(_ answer: Bool) async {
        offline = !answer
        refreshWaiting()
        if answer { await sendWaiting(); cameBack += 1; await refreshBadges() }
    }

    private func sendWaiting() async {
        await api?.sendWaiting()
        refreshWaiting()
    }

    func refreshWaiting() {
        let rows = api?.offline?.waiting ?? []
        if rows != waiting { waiting = rows }
    }

    func discard(_ row: OfflineStore.Waiting) {
        api?.offline?.sent(row.id)
        refreshWaiting()
        cameBack += 1
    }

    private func use(_ url: URL) {
        let api = ClusterAPI(baseURL: url)
        api.offline = OfflineStore.last(on: url)
        offline = false
        api.onReach = { [weak self, weak api] answer in
            Task { @MainActor in if let self, let api, self.api === api { await self.reached(answer) } }
        }
        api.onConfirm = { [weak api] needs in
            guard let api else { return }
            try await Identity.confirm(needs, with: api)
        }
        api.onSignedOut = { [weak self] in
            Task { @MainActor in if self?.phase == .ready { self?.endSession() } }
        }
        self.api = api
        studio = nil
        Task { studio = try? await api.get("/api/setup/status", as: StudioBrand.self) }
    }

    private func restoreSession() async {
        do { try accept(user: try await client.get("/api/me", as: MeResponse.self).user, nextStep: nil) }
        catch {
            // The session ended, so what it had read goes too.
            if (error as? APIError)?.unreachable != true { api?.offline?.forget() }
            api?.offline = nil
            phase = .signIn
        }
    }

    private func accept(_ result: LoginResponse) throws {
        guard let user = result.user else {
            throw APIError(status: 0, code: "NO_SESSION", message: "Sign-in didn't finish. Try again.")
        }
        try accept(user: user, nextStep: result.nextStep)
    }

    private func accept(user: User, nextStep: String?) throws {
        self.user = user
        signedOutByHand = false
        if let step = nextStep ?? user.nextAuthStep, step != "NONE" {
            phase = .blocked("Finish setting up your account in Cluster on the web, then sign in here.")
        } else if let type = user.accountType, type != "employee" {
            phase = .blocked("This account uses the Cluster portal. Open it in your browser to continue.")
        } else {
            if let api {
                let store = OfflineStore(server: api.baseURL, person: user.id)
                OfflineStore.remember(server: api.baseURL, person: user.id)
                api.offline = store
                if !store.has("/api/me") { Task { await refreshUser() } }
            }
            phase = .ready
            SharedStore.save(server: api?.baseURL)
        }
    }

    private func endSession() {
        if let url = api?.baseURL, let cookies = HTTPCookieStorage.shared.cookies(for: url) {
            cookies.forEach(HTTPCookieStorage.shared.deleteCookie)
        }
        SharedStore.save(server: nil)
        api?.offline?.forget()
        api?.offline = nil
        offline = false
        waiting = []
        Task { try? await UNUserNotificationCenter.current().setBadgeCount(0) }
        deepLink = nil
        tab = nil
        user = nil
        chatUnread = 0
        ticketsWaiting = 0
        ticketsHeld = 0
        chatLog = []
        presenceByPerson = [:]
        presenceAt = nil
        phase = .signIn
    }
}
