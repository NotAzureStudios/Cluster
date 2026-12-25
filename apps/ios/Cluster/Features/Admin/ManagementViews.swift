import SwiftUI
import UIKit

// MARK: User administration

struct ManagedAccount: Decodable, Identifiable {
    struct Manager: Decodable { let id: String; let displayName: String }
    let id: String
    let username: String
    let displayName: String
    let email: String?
    let accountType: String
    let accountState: String
    let workspaceRole: String?
    let department: String?
    let jobTitle: String?
    let manager: Manager?
    let accessExpiresAt: String?
    let lastSeenAt: String?
    let archived: Bool

    var stateLabel: String {
        switch accountState {
        case "ACTIVE": "Active"
        case "SUSPENDED": "Suspended"
        case "DISABLED": "Disabled"
        case "PASSWORD_RESET_REQUIRED": "Password reset pending"
        case "PROVISIONED", "INVITED": "Setting up"
        default: accountState.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    var stateColor: Color {
        switch accountState {
        case "ACTIVE": .green
        case "SUSPENDED": .orange
        case "DISABLED": .red
        default: .secondary
        }
    }
}

private struct AccountPage: Decodable { let items: [ManagedAccount]; let total: Int? }

/// Every account in the studio, for admins: state, role, and the account actions the web offers.
struct UserAdminView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var status = "all"

    var body: some View {
        Loader(load: load) { page, reload in
            List {
                Section {
                    Picker("Show", selection: $status) {
                        Text("Everyone").tag("all")
                        Text("Setting up").tag("setup")
                        Text("Restricted").tag("restricted")
                        Text("Access ending").tag("expiring")
                        Text("Access ended").tag("expired")
                        Text("Archived").tag("archived")
                    }
                    .pickerStyle(.menu)
                } footer: {
                    if let total = page.total { Text(total == 1 ? "1 account" : "\(total) accounts") }
                }
                Section {
                    if page.items.isEmpty { EmptyNote(text: "No accounts match") }
                    ForEach(page.items) { account in
                        NavigationLink { AccountDetailView(account: account, changed: reload) } label: { AccountRow(account: account) }
                    }
                }
            }
        }
        .id("\(status)|\(search)")
        .searchable(text: $search, prompt: "Search people")
        .navigationTitle("User administration")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> AccountPage {
        var query = "limit=100&status=\(status)"
        if let term = search.nonEmpty?.addingPercentEncoding(withAllowedCharacters: .alphanumerics) { query += "&search=\(term)" }
        return try await model.client.get("/api/admin/users/management?\(query)", as: AccountPage.self)
    }
}

private struct AccountRow: View {
    let account: ManagedAccount
    var body: some View {
        HStack(spacing: 12) {
            Avatar(name: account.displayName, url: nil, size: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text(account.displayName).font(.cBody)
                Text(["@\(account.username)", account.jobTitle, account.accountType == "employee" ? nil : account.accountType.capitalized]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            if account.accountState != "ACTIVE" { Pill(text: account.stateLabel, color: account.stateColor) }
        }
    }
}

/// One account, with suspend, disable, reactivate, a temporary password or an
/// activation link. Each asks first, as on the web.
struct AccountDetailView: View {
    @Environment(AppModel.self) private var model
    let account: ManagedAccount
    let changed: () async -> Void

    private enum Pending: String, Identifiable { case suspend, disable, reactivate, password, invite; var id: String { rawValue } }
    private struct Handoff: Identifiable { let title: String; let value: String; let note: String; var id: String { value } }

    @State private var state: String
    @State private var pending: Pending?
    @State private var busy = false
    @State private var error: String?
    @State private var handoff: Handoff?

    init(account: ManagedAccount, changed: @escaping () async -> Void) {
        self.account = account
        self.changed = changed
        _state = State(initialValue: account.accountState)
    }

    private var isMe: Bool { account.id == model.user?.id }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(account.displayName).font(.cTitle)
                    Text("@\(account.username)").font(.cFootnote).foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
                LabeledContent("Status") { Pill(text: ManagedAccountState.label(state), color: ManagedAccountState.color(state)) }
                LabeledContent("Account", value: account.accountType.capitalized)
                if let role = account.workspaceRole { LabeledContent("Role", value: role.capitalized) }
                if let department = account.department { LabeledContent("Department", value: department) }
                if let title = account.jobTitle { LabeledContent("Job", value: title) }
                if let manager = account.manager { LabeledContent("Manager", value: manager.displayName) }
                if let email = account.email { LabeledContent("Email", value: email) }
                if let seen = account.lastSeenAt.flatMap(ClusterDate.parse) { LabeledContent("Last seen", value: Format.relative(seen)) }
                if let ends = account.accessExpiresAt.flatMap(ClusterDate.parse) {
                    LabeledContent("Access ends", value: ends.formatted(date: .abbreviated, time: .omitted))
                }
                NavigationLink(value: Route.person(id: account.id)) { Label("Profile", systemImage: "person.crop.circle") }
            }
            if !isMe && !account.archived {
                Section {
                    if state == "SUSPENDED" || state == "DISABLED" {
                        Button("Reactivate", systemImage: "checkmark.circle") { pending = .reactivate }
                    } else {
                        Button("Suspend", systemImage: "pause.circle", role: .destructive) { pending = .suspend }
                    }
                    if state != "DISABLED" {
                        Button("Disable", systemImage: "nosign", role: .destructive) { pending = .disable }
                    }
                } header: {
                    Text("Access")
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
                Section("Sign-in") {
                    Button("Issue a temporary password", systemImage: "key") { pending = .password }
                    Button("Send an activation link instead", systemImage: "link") { pending = .invite }
                }
            }
        }
        .disabled(busy)
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(title(pending), isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), titleVisibility: .visible) {
            if let action = pending {
                Button(confirmLabel(action), role: action == .reactivate ? nil : .destructive) { Task { await run(action) } }
            }
        } message: {
            Text(message(pending))
        }
        .sheet(item: $handoff) { handoff in
            NavigationStack {
                Form {
                    Section {
                        Text(handoff.value).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = handoff.value }
                        if handoff.value.hasPrefix("http"), let url = URL(string: handoff.value) {
                            ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                        }
                    } footer: {
                        Text(handoff.note)
                    }
                }
                .navigationTitle(handoff.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { self.handoff = nil } } }
            }
            .interactiveDismissDisabled()
        }
    }

    private func title(_ action: Pending?) -> String {
        switch action {
        case .suspend: "Suspend \(account.displayName)?"
        case .disable: "Disable \(account.displayName)?"
        case .reactivate: "Reactivate \(account.displayName)?"
        case .password: "Issue a temporary password?"
        case .invite: "Send an activation link?"
        case nil: ""
        }
    }

    private func confirmLabel(_ action: Pending) -> String {
        switch action {
        case .suspend: "Suspend account"
        case .disable: "Disable account"
        case .reactivate: "Reactivate"
        case .password: "Reset password"
        case .invite: "Issue activation link"
        }
    }

    private func message(_ action: Pending?) -> String {
        switch action {
        case .suspend: "They're signed out everywhere and can't sign in until you reactivate them."
        case .disable: "They're signed out everywhere, and their devices and sign-in keys are removed."
        case .reactivate: "They can sign in again. Any password setup they owe still applies."
        case .password: "Their password is reset and they're signed out everywhere. The new password shows once, so share it privately."
        case .invite: "Their temporary password stops working. The link works once, for 24 hours. Share it privately."
        case nil: ""
        }
    }

    private func run(_ action: Pending) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            switch action {
            case .suspend, .disable, .reactivate:
                let target = action == .suspend ? "SUSPENDED" : action == .disable ? "DISABLED" : "ACTIVE"
                try await model.client.call("PATCH", "/api/admin/users/\(account.id)/account-state", ["state": target])
                state = target
            case .password:
                struct Issued: Decodable { let username: String; let temporaryPassword: String }
                let issued = try await model.client.call("POST", "/api/admin/users/\(account.id)/password-reset", [String: Any](), as: Issued.self)
                state = "PASSWORD_RESET_REQUIRED"
                handoff = Handoff(title: "Temporary password", value: issued.temporaryPassword,
                                  note: "For @\(issued.username). It won't show again. They'll choose a new one when they sign in.")
            case .invite:
                struct Issued: Decodable { let username: String; let activationLink: String; let expiresAt: Date? }
                let issued = try await model.client.call("POST", "/api/admin/users/\(account.id)/account-invitations", [String: Any](), as: Issued.self)
                handoff = Handoff(title: "Activation link", value: issued.activationLink,
                                  note: "For @\(issued.username). Works once\(issued.expiresAt.map { ", until \($0.formatted(date: .abbreviated, time: .shortened))" } ?? ""). It won't show again.")
            }
            await changed()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

enum ManagedAccountState {
    static func label(_ state: String) -> String {
        switch state {
        case "ACTIVE": "Active"
        case "SUSPENDED": "Suspended"
        case "DISABLED": "Disabled"
        case "PASSWORD_RESET_REQUIRED": "Password reset pending"
        default: state.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func color(_ state: String) -> Color {
        switch state {
        case "ACTIVE": .green
        case "SUSPENDED": .orange
        case "DISABLED": .red
        default: .secondary
        }
    }
}

// MARK: Studio health

private struct IncidentList: Decodable {
    struct Incident: Decodable, Identifiable {
        let id: String
        let title: String
        let summary: String?
        let severity: String
        let status: String
        let ownerName: String?
        let acknowledgedAt: Date?
        let openedAt: Date?
    }
    let incidents: [Incident]
}

private struct JobList: Decodable {
    struct Job: Decodable, Identifiable {
        let id: String
        let queue: String?
        let type: String
        let status: String
        let attempts: Int?
        let maxAttempts: Int?
        let lastError: String?
        let updatedAt: Date?

        private enum Keys: String, CodingKey { case id, queue, type, status, attempts, maxAttempts, lastError, updatedAt }
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Keys.self)
            id = try container.decode(String.self, forKey: .id)
            type = try container.decode(String.self, forKey: .type)
            status = try container.decode(String.self, forKey: .status)
            queue = try? container.decodeIfPresent(String.self, forKey: .queue)
            attempts = try? container.decodeIfPresent(Int.self, forKey: .attempts)
            maxAttempts = try? container.decodeIfPresent(Int.self, forKey: .maxAttempts)
            lastError = try? container.decodeIfPresent(String.self, forKey: .lastError)
            updatedAt = try? container.decodeIfPresent(Date.self, forKey: .updatedAt)
        }
    }
    let jobs: [Job]
}

/// Server checks, open incidents and failed background work, for admins.
struct StudioHealthView: View {
    @Environment(AppModel.self) private var model
    @State private var error: String?
    @State private var confirmingRetryAll = false

    private struct Snapshot {
        let health: StudioSnapshot.Health?
        let incidents: [IncidentList.Incident]
        let failed: [JobList.Job]
    }

    var body: some View {
        Loader(load: load) { snapshot, reload in
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                Section {
                    if let health = snapshot.health {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Self.stateLabel(health.operational.state)).font(.cHeadline)
                                if let version = health.version { Text("Cluster \(version)").font(.cCaption).foregroundStyle(.secondary) }
                            }
                        } icon: {
                            Image(systemName: health.operational.state == "healthy" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                                .foregroundStyle(Self.color(health.operational.state))
                        }
                        ForEach(health.operational.checks, id: \.key) { check in
                            HStack {
                                Circle().fill(Self.color(check.status)).frame(width: 8, height: 8)
                                Text(check.key.replacingOccurrences(of: "_", with: " ").capitalized).font(.cBody)
                                Spacer()
                                if let detail = check.detail { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
                            }
                        }
                    } else {
                        EmptyNote(text: "Server checks aren't available")
                    }
                } header: { Text("Server") }
                Section("Open incidents") {
                    if snapshot.incidents.isEmpty { EmptyNote(text: "No open incidents") }
                    ForEach(snapshot.incidents) { incident in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(incident.title).font(.cBody).lineLimit(2)
                                Spacer()
                                Pill(text: incident.severity.capitalized, color: ["critical", "high", "sev1", "sev2"].contains(incident.severity) ? .red : .orange)
                            }
                            if let summary = incident.summary?.nonEmpty { Text(summary).font(.cCaption).foregroundStyle(.secondary).lineLimit(3) }
                            Text([incident.status.capitalized, incident.ownerName, incident.openedAt.map { "Opened \(Format.relative($0))" },
                                  incident.acknowledgedAt == nil ? "Not acknowledged" : nil].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption).foregroundStyle(.secondary)
                        }
                        .swipeActions {
                            if incident.acknowledgedAt == nil {
                                Button("Acknowledge", systemImage: "hand.raised") { Task { await post("/api/admin/operations/incidents/\(incident.id)/acknowledge", [:], reload) } }
                                    .tint(.clusterAccent)
                            }
                        }
                        .contextMenu {
                            if incident.acknowledgedAt == nil {
                                Button("Acknowledge", systemImage: "hand.raised") { Task { await post("/api/admin/operations/incidents/\(incident.id)/acknowledge", [:], reload) } }
                            }
                        }
                    }
                }
                Section {
                    if snapshot.failed.isEmpty { EmptyNote(text: "No failed background work") }
                    ForEach(snapshot.failed) { job in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(job.type.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: ".", with: " ").capitalized).font(.cBody)
                            Text([job.queue, job.attempts.map { "Tried \($0) time\($0 == 1 ? "" : "s")" }, job.updatedAt.map { Format.relative($0) }]
                                .compactMap { $0 }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                            if let message = job.lastError?.nonEmpty { Text(message).font(.cCaption).foregroundStyle(.red).lineLimit(3) }
                        }
                        .swipeActions {
                            Button("Retry", systemImage: "arrow.clockwise") { Task { await post("/api/admin/operations/jobs/\(job.id)/retry", [:], reload) } }
                                .tint(.clusterAccent)
                        }
                        .contextMenu {
                            Button("Retry", systemImage: "arrow.clockwise") { Task { await post("/api/admin/operations/jobs/\(job.id)/retry", [:], reload) } }
                        }
                    }
                    if snapshot.failed.count > 1 {
                        Button("Retry all failed", systemImage: "arrow.clockwise.circle") { confirmingRetryAll = true }
                    }
                } header: {
                    Text("Failed background work")
                }
            }
            .confirmationDialog("Retry failed background work?", isPresented: $confirmingRetryAll, titleVisibility: .visible) {
                Button("Retry up to 25") { Task { await post("/api/admin/operations/jobs/retry-failed", ["limit": 25], reload) } }
            }
        }
        .navigationTitle("Studio health")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> Snapshot {
        let api = model.client
        async let health = try? api.get("/api/admin/operations/health", as: StudioSnapshot.Health.self)
        async let incidents = try? api.get("/api/admin/operations/incidents?limit=50", as: IncidentList.self)
        async let jobs = try? api.get("/api/admin/operations/jobs?status=failed&limit=50", as: JobList.self)
        let open = (await incidents?.incidents ?? []).filter { !["resolved", "closed"].contains($0.status) }
        return Snapshot(health: await health, incidents: open, failed: await jobs?.jobs ?? [])
    }

    private func post(_ path: String, _ body: [String: Any], _ reload: () async -> Void) async {
        do { try await model.client.call("POST", path, body); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }

    static func stateLabel(_ state: String) -> String {
        switch state {
        case "healthy": "All systems normal"
        case "degraded": "Degraded"
        case "unknown": "No data"
        default: "Down"
        }
    }

    static func color(_ status: String) -> Color {
        switch status {
        case "pass", "healthy": .green
        case "warn", "degraded": .orange
        default: .red
        }
    }
}

// MARK: Sign-ins

private struct SessionList: Decodable {
    struct Session: Decodable, Identifiable {
        let id: String
        let createdAt: Date?
        let lastSeenAt: Date?
        let authMethod: String?
        let userAgent: String?
        let ipAddress: String?
        let current: Bool
    }
    let sessions: [Session]
}

/// Where you're signed in, with signing out one device or every other one.
struct SessionsView: View {
    @Environment(AppModel.self) private var model
    @State private var error: String?
    @State private var confirmingOthers = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/me/sessions", as: SessionList.self).sessions }) { sessions, reload in
            let ordered = sessions.sorted { ($0.current ? 0 : 1, -($0.lastSeenAt?.timeIntervalSince1970 ?? 0)) < ($1.current ? 0 : 1, -($1.lastSeenAt?.timeIntervalSince1970 ?? 0)) }
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                Section {
                    ForEach(ordered) { session in
                        HStack(spacing: 12) {
                            Image(systemName: Self.symbol(session.userAgent)).frame(width: 26).foregroundStyle(Color.clusterAccent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Self.device(session.userAgent)).font(.cBody).lineLimit(1)
                                Text([session.current ? "This device" : session.lastSeenAt.map { "Active \(Format.relative($0))" },
                                      session.ipAddress, session.authMethod.map(Self.method)].compactMap { $0 }.joined(separator: " · "))
                                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                        .swipeActions {
                            if !session.current {
                                Button("Sign out", role: .destructive) { Task { await revoke(session.id, reload) } }
                            }
                        }
                    }
                } footer: {
                    Text("Swipe a device to sign it out.")
                }
                if sessions.count > 1 {
                    Section {
                        Button("Sign out every other device", role: .destructive) { confirmingOthers = true }
                    }
                }
            }
            .confirmationDialog("Sign out every other device?", isPresented: $confirmingOthers, titleVisibility: .visible) {
                Button("Sign out others", role: .destructive) { Task { await revokeOthers(reload) } }
            } message: {
                Text("This iPhone stays signed in.")
            }
        }
        .navigationTitle("Sign-ins")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func revoke(_ id: String, _ reload: () async -> Void) async {
        do { try await model.client.call("DELETE", "/api/me/sessions/\(id)"); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }

    private func revokeOthers(_ reload: () async -> Void) async {
        do {
            try await model.client.call("POST", "/api/me/sessions/revoke-others", [:], headers: ["X-Cluster-Confirmation": "REVOKE OTHER SESSIONS"])
            error = nil
        } catch { self.error = error.localizedDescription }
        await reload()
    }

    static func device(_ agent: String?) -> String {
        let text = agent ?? ""
        let os = text.contains("iPhone") ? "iPhone" : text.contains("iPad") ? "iPad" : text.contains("Mac OS") || text.contains("Macintosh") ? "Mac"
            : text.contains("Windows") ? "Windows" : text.contains("Android") ? "Android" : text.contains("Linux") ? "Linux" : nil
        let app = text.contains("ClusterDesktop") || text.contains("Electron") ? "Cluster desktop" : text.contains("CFNetwork") || text.contains("Cluster/") ? "Cluster app"
            : text.contains("Edg/") ? "Edge" : text.contains("Chrome") ? "Chrome" : text.contains("Firefox") ? "Firefox" : text.contains("Safari") ? "Safari" : nil
        let parts = [app, os].compactMap { $0 }
        return parts.isEmpty ? (agent?.nonEmpty ?? "Unknown device") : parts.joined(separator: " on ")
    }

    static func symbol(_ agent: String?) -> String {
        let text = agent ?? ""
        if text.contains("iPhone") || text.contains("CFNetwork") || text.contains("Android") { return "iphone" }
        if text.contains("iPad") { return "ipad" }
        return "laptopcomputer"
    }

    static func method(_ raw: String) -> String {
        switch raw {
        case "passkey": "Passkey"
        case "password": "Password"
        default: raw.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}
