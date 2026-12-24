import SwiftUI
import UIKit

// MARK: Models

struct DeliveryBuild: Decodable, Identifiable {
    struct Provenance: Decodable { let repositoryName: String?; let branch: String?; let shortRevision: String?; let commitMessage: String?; let reviewTitle: String? }
    let id: String
    let projectId: String
    let title: String
    let version: String
    let platform: String
    let channel: String?
    let buildNumber: String?
    let qaStatus: String
    let approval: String
    let artifactUrl: String?
    let changelog: String?
    let pinned: Bool?
    let signed: Bool?
    let fileSize: String?
    let sourceBranch: String?
    let provenance: Provenance?
    let createdAt: Date?
    let revision: Int

    var qaLabel: String {
        switch qaStatus {
        case "passed": "QA passed"
        case "failed": "QA failed"
        case "testing": "Testing"
        default: "Not tested"
        }
    }
    var qaColor: Color {
        switch qaStatus {
        case "passed": .green
        case "failed": .red
        case "testing": .orange
        default: .secondary
        }
    }
    var approvalLabel: String {
        switch approval {
        case "approved": "Approved"
        case "blocked": "Blocked"
        case "pending": "Waiting for approval"
        default: "Draft"
        }
    }
}

struct DeliveryQaSession: Decodable, Identifiable {
    let id: String
    let projectId: String
    let buildId: String
    let build: String
    let platform: String
    let environment: String
    let scope: String
    let status: String
    let decision: String
    let passed: Int
    let failed: Int
    let blocked: Int
    let skipped: Int
    let notes: String
    let owner: String?
    let ownerId: String?
    let startedAt: Date?
    let completedAt: Date?
    let signedOffBy: String?
    let retestOfSessionId: String?
    let revision: Int

    var statusColor: Color {
        switch status {
        case "passed": .green
        case "failed": .red
        case "blocked": .orange
        default: .clusterAccent
        }
    }
}

struct DeliveryRelease: Decodable, Identifiable {
    let id: String
    let projectId: String
    let title: String
    let buildId: String
    let buildVersion: String
    let platform: String
    let qaStatus: String
    let features: [String]
    let fixes: [String]
    let knownIssues: [String]
    let body: String
    let status: String
    let publishedAt: Date?
    let updatedAt: Date?
    let revision: Int

    var statusLabel: String {
        switch status {
        case "published": "Published"
        case "review": "In review"
        default: "Draft"
        }
    }
}

private struct DeliveryList<Record: Decodable>: Decodable { let records: [Record] }

enum Delivery {
    static func path(_ projectId: String, _ kind: String, _ id: String? = nil) -> String {
        "/api/projects/\(projectId)/delivery/\(kind)" + (id.map { "/\($0)" } ?? "")
    }

    @MainActor
    static func list<Record: Decodable>(_ model: AppModel, _ projectId: String, _ kind: String, as type: Record.Type) async throws -> [Record] {
        try await model.client.get(path(projectId, kind), as: DeliveryList<Record>.self).records
    }

    /// An id in the form the web makes for new records.
    static func newId(_ prefix: String) -> String {
        let time = String(Int(Date().timeIntervalSince1970 * 1000), radix: 36)
        let letters = "abcdefghijklmnopqrstuvwxyz0123456789"
        let random = String((0..<7).map { _ in letters.randomElement()! })
        return "\(prefix)-\(time)-\(random)"
    }

    static func iso(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    static let sessionKeys = ["buildId", "planId", "retestOfSessionId", "regressionBaseBuildId", "platform", "configuration", "suite", "environment", "scope",
                              "owner", "ownerId", "testerIds", "status", "decision", "passed", "failed", "blocked", "skipped", "notes", "startedAt", "completedAt",
                              "signedOffBy", "signedOffById", "signedOffAt"]
    static let releaseKeys = ["title", "buildId", "features", "fixes", "knownIssues", "body", "status"]

    /// The record as the server last sent it, cut down to the fields a save takes.
    @MainActor
    static func payload(_ model: AppModel, _ projectId: String, _ kind: String, _ id: String, keys: [String]) async throws -> (payload: [String: Any], revision: Int?) {
        let raw = try await model.client.json(path(projectId, kind, id))
        var payload: [String: Any] = [:]
        for key in keys {
            if let value = raw[key], !(value is NSNull) { payload[key] = value }
        }
        return (payload, raw["revision"] as? Int)
    }
}

// MARK: Builds

/// A project's builds, newest first, with releases and QA a tap away.
struct BuildsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    @State private var creating = false

    var body: some View {
        Loader(load: { try await Delivery.list(model, projectId, "build", as: DeliveryBuild.self) }) { builds, reload in
            List {
                Section {
                    NavigationLink(value: Route.qaSessions(projectId: projectId)) { Label("QA sessions", systemImage: "checklist") }
                    NavigationLink(value: Route.qaPlans(projectId: projectId)) { Label("QA plans", systemImage: "list.bullet.clipboard") }
                    NavigationLink(value: Route.releases(projectId: projectId)) { Label("Releases", systemImage: "shippingbox") }
                }
                Section("Builds") {
                    if builds.isEmpty { EmptyNote(text: "No builds yet") }
                    ForEach(builds) { build in
                        NavigationLink(value: Route.build(projectId: projectId, id: build.id)) { BuildRow(build: build) }
                    }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New build", systemImage: "plus") { creating = true } } }
            .sheet(isPresented: $creating) { NewBuildView(projectId: projectId) { await reload() } }
        }
        .navigationTitle("Builds")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct BuildRow: View {
    let build: DeliveryBuild

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(build.version).font(.cBody)
                    if build.pinned == true { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary) }
                }
                Text(BuildRow.detail(build)).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            Pill(text: build.qaLabel, color: build.qaColor)
        }
    }

    static func detail(_ build: DeliveryBuild) -> String {
        var parts = [build.platform]
        if let channel = build.channel?.nonEmpty { parts.append(channel.capitalized) }
        parts.append(build.approvalLabel)
        if let date = build.createdAt { parts.append(Format.relative(date)) }
        return parts.joined(separator: " · ")
    }
}

/// One build: where it came from, its QA and approval, and the file to install.
struct BuildDetailView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let buildId: String

    @State private var error: String?
    @State private var busy = false
    @State private var starting: DeliveryBuild?
    @State private var editing: DeliveryBuild?

    var body: some View {
        Loader(load: load) { loaded, reload in
            let build = loaded.build
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(build.title).font(.cTitle)
                        Text(BuildRow.detail(build)).font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    HStack {
                        Pill(text: build.qaLabel, color: build.qaColor)
                        Pill(text: build.approvalLabel, color: build.approval == "approved" ? .green : build.approval == "blocked" ? .red : .secondary)
                    }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                if let link = build.artifactUrl?.nonEmpty, let url = URL(string: link) {
                    Section {
                        Button { UIApplication.shared.open(url) } label: { Label("Download or install", systemImage: "arrow.down.app") }
                        if let size = build.fileSize?.nonEmpty { LabeledContent("Size", value: size) }
                    } footer: {
                        Text("Opens the build's file link. iPhone builds install through the link your studio set up, such as TestFlight.")
                    }
                }
                Section("Source") {
                    if let repo = build.provenance?.repositoryName { LabeledContent("Repository", value: repo) }
                    if let branch = build.provenance?.branch ?? build.sourceBranch { LabeledContent("Branch", value: branch) }
                    if let revision = build.provenance?.shortRevision { LabeledContent("Commit", value: revision).monospacedDigit() }
                    if let message = build.provenance?.commitMessage?.nonEmpty { Text(message).font(.cCaption).foregroundStyle(.secondary).lineLimit(4) }
                    if let review = build.provenance?.reviewTitle { LabeledContent("Code review", value: review) }
                }
                if let changelog = build.changelog?.nonEmpty {
                    Section("Changes") { Text(Format.markdown(changelog)).font(.cCallout) }
                }
                Section("QA") {
                    let sessions = loaded.sessions
                    if sessions.isEmpty { EmptyNote(text: "No QA sessions on this build") }
                    ForEach(sessions) { session in
                        NavigationLink(value: Route.qaSession(projectId: projectId, id: session.id)) { QaSessionRow(session: session) }
                    }
                    Button("Start a QA session", systemImage: "play.circle") { starting = build }
                }
                Section {
                    if build.approval != "approved" {
                        Button("Approve build", systemImage: "checkmark.seal") { Task { await setApproval(build, "approved", reload) } }
                    }
                    if build.approval != "blocked" {
                        Button("Block build", systemImage: "hand.raised", role: .destructive) { Task { await setApproval(build, "blocked", reload) } }
                    }
                    if build.approval == "draft" {
                        Button("Ask for approval", systemImage: "paperplane") { Task { await setApproval(build, "pending", reload) } }
                    }
                    Button(build.pinned == true ? "Unpin" : "Pin", systemImage: build.pinned == true ? "pin.slash" : "pin") {
                        Task { await save(build, ["pinned": !(build.pinned ?? false)], reload) }
                    }
                } footer: {
                    Text("Approving or blocking a build needs manage access to the project.")
                }
                .disabled(busy)
            }
            .sheet(item: $starting) { build in
                StartQaSessionSheet(build: build) { await reload() }
            }
            .sheet(item: $editing) { build in BuildEditor(build: build) { await reload() } }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Edit") { editing = build } } }
        }
        .navigationTitle("Build")
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct Loaded { let build: DeliveryBuild; let sessions: [DeliveryQaSession] }

    private func load() async throws -> Loaded {
        async let build = model.client.get(Delivery.path(projectId, "build", buildId), as: DeliveryBuild.self)
        async let sessions = Delivery.list(model, projectId, "qa-session", as: DeliveryQaSession.self)
        let (b, s) = try await (build, sessions)
        return Loaded(build: b, sessions: s.filter { $0.buildId == buildId })
    }

    private func setApproval(_ build: DeliveryBuild, _ approval: String, _ reload: () async -> Void) async {
        await save(build, ["approval": approval], reload)
    }

    private func save(_ build: DeliveryBuild, _ payload: [String: Any], _ reload: () async -> Void) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.client.call("PUT", Delivery.path(projectId, "build", build.id), ["payload": payload, "expectedRevision": build.revision])
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: QA

private struct QaSessionRow: View {
    let session: DeliveryQaSession

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text("\(session.build) · \(session.scope.capitalized)").font(.cBody).lineLimit(1)
                Text("\(session.platform) · \(session.environment) · \(session.passed) passed, \(session.failed) failed, \(session.blocked) blocked")
                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            Pill(text: session.status.capitalized, color: session.statusColor)
        }
    }
}

/// QA sessions across a project's builds, running ones first.
struct QaSessionsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String

    @State private var picking = false
    @State private var starting: DeliveryBuild?

    var body: some View {
        Loader(load: load) { loaded, reload in
            List {
                let running = loaded.sessions.filter { $0.status == "running" || $0.status == "planned" }
                let finished = loaded.sessions.filter { $0.status != "running" && $0.status != "planned" }
                if loaded.sessions.isEmpty { EmptyNote(text: "No QA sessions yet") }
                if !running.isEmpty {
                    Section("Running") {
                        ForEach(running) { session in
                            NavigationLink(value: Route.qaSession(projectId: projectId, id: session.id)) { QaSessionRow(session: session) }
                        }
                    }
                }
                if !finished.isEmpty {
                    Section("Finished") {
                        ForEach(finished.prefix(40)) { session in
                            NavigationLink(value: Route.qaSession(projectId: projectId, id: session.id)) { QaSessionRow(session: session) }
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        ForEach(loaded.builds.prefix(12)) { build in
                            Button("\(build.version) · \(build.platform)") { starting = build }
                        }
                    } label: { Image(systemName: "plus") }
                    .disabled(loaded.builds.isEmpty)
                    .accessibilityLabel("Start a QA session")
                }
            }
            .sheet(item: $starting) { build in
                StartQaSessionSheet(build: build) { await reload() }
            }
        }
        .navigationTitle("QA sessions")
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct Loaded { let sessions: [DeliveryQaSession]; let builds: [DeliveryBuild] }

    private func load() async throws -> Loaded {
        async let sessions = Delivery.list(model, projectId, "qa-session", as: DeliveryQaSession.self)
        async let builds = Delivery.list(model, projectId, "build", as: DeliveryBuild.self)
        return try await Loaded(sessions: sessions, builds: builds)
    }
}

/// Start a test pass on one build.
struct StartQaSessionSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let build: DeliveryBuild
    let done: () async -> Void

    @State private var environment = ""
    @State private var scope = "smoke"
    @State private var notes = ""
    @State private var busy = false
    @State private var error: String?

    private static let scopes = ["smoke", "regression", "compatibility", "certification", "playtest"]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Build", value: "\(build.version) · \(build.platform)")
                    TextField("Where you're testing, like iPhone 16 or Steam Deck", text: $environment)
                    Picker("Kind of test", selection: $scope) {
                        ForEach(Self.scopes, id: \.self) { Text($0.capitalized).tag($0) }
                    }
                }
                Section("Notes") { TextField("Optional", text: $notes, axis: .vertical).lineLimit(2...6) }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .navigationTitle("Start QA")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Starting…" : "Start") { Task { await start() } }.disabled(busy || environment.nonEmpty == nil)
                }
            }
        }
    }

    private func start() async {
        busy = true
        defer { busy = false }
        let payload: [String: Any] = [
            "buildId": build.id, "platform": build.platform, "environment": environment.trimmingCharacters(in: .whitespaces), "scope": scope,
            "owner": model.user?.name ?? "", "ownerId": model.user.map { $0.id as Any } ?? NSNull(), "testerIds": [String](),
            "status": "running", "decision": "pending", "passed": 0, "failed": 0, "blocked": 0, "skipped": 0,
            "notes": notes, "startedAt": Delivery.iso(.now),
        ]
        do {
            try await model.client.call("PUT", Delivery.path(build.projectId, "qa-session", Delivery.newId("qa-session")), ["payload": payload])
            await done()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// A running test pass: count results as you go, add notes, sign off, or log a fix ticket.
struct QaSessionView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let sessionId: String

    @State private var notes: String?
    @State private var busy = false
    @State private var error: String?
    @State private var info: String?

    var body: some View {
        Loader(load: { try await model.client.get(Delivery.path(projectId, "qa-session", sessionId), as: DeliveryQaSession.self) }) { session, reload in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(session.build) · \(session.scope.capitalized)").font(.cTitle)
                        Text("\(session.platform) · \(session.environment)").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    HStack {
                        Pill(text: session.status.capitalized, color: session.statusColor)
                        Pill(text: Self.decisionLabel(session.decision), color: session.decision == "go" ? .green : session.decision == "no-go" ? .red : .secondary)
                    }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    if let info { Text(info).font(.cFootnote).foregroundStyle(.secondary) }
                }
                Section("Results") {
                    counter("Passed", "passed", session.passed, .green, session, reload)
                    counter("Failed", "failed", session.failed, .red, session, reload)
                    counter("Blocked", "blocked", session.blocked, .orange, session, reload)
                    counter("Skipped", "skipped", session.skipped, .secondary, session, reload)
                }
                Section("Notes") {
                    TextField("What you saw", text: Binding(get: { notes ?? session.notes }, set: { notes = $0 }), axis: .vertical)
                        .lineLimit(3...10)
                    if let edited = notes, edited != session.notes {
                        Button("Save notes") { Task { await save(session, ["notes": edited], reload); notes = nil } }
                    }
                }
                Section {
                    Button("Sign off: go", systemImage: "checkmark.circle") { Task { await signOff(session, "go", reload) } }
                    Button("Sign off: go with conditions", systemImage: "exclamationmark.circle") { Task { await signOff(session, "conditional", reload) } }
                    Button("Sign off: no-go", systemImage: "xmark.circle", role: .destructive) { Task { await signOff(session, "no-go", reload) } }
                } header: {
                    Text("Sign-off")
                } footer: {
                    if let who = session.signedOffBy { Text("Signed off by \(who).") }
                }
                Section {
                    if session.failed > 0 || session.blocked > 0 {
                        Button("Log a fix ticket", systemImage: "ticket") { Task { await logTicket(session) } }
                    }
                    Button("Start a retest", systemImage: "arrow.clockwise") { Task { await retest(session) } }
                }
                .disabled(busy)
            }
        }
        .navigationTitle("QA session")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func counter(_ label: String, _ key: String, _ value: Int, _ color: Color, _ session: DeliveryQaSession, _ reload: @escaping () async -> Void) -> some View {
        HStack {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(label).font(.cBody)
            Spacer()
            Text("\(value)").font(Brand.font(17, .bold)).monospacedDigit().frame(minWidth: 32)
            Stepper(label, onIncrement: { Task { await count(session, key, 1, reload) } },
                    onDecrement: { Task { await count(session, key, -1, reload) } })
                .labelsHidden()
                .disabled(busy)
        }
    }

    static func decisionLabel(_ decision: String) -> String {
        switch decision {
        case "go": "Go"
        case "no-go": "No-go"
        case "conditional": "Go with conditions"
        default: "No decision"
        }
    }

    private func count(_ session: DeliveryQaSession, _ key: String, _ delta: Int, _ reload: () async -> Void) async {
        var counts = ["passed": session.passed, "failed": session.failed, "blocked": session.blocked, "skipped": session.skipped]
        counts[key] = max(0, (counts[key] ?? 0) + delta)
        let failed = counts["failed"] ?? 0, blocked = counts["blocked"] ?? 0, passed = counts["passed"] ?? 0
        let status = failed > 0 ? "failed" : blocked > 0 ? "blocked" : passed > 0 ? "passed" : "running"
        let decision = failed > 0 ? "no-go" : blocked > 0 ? "conditional" : passed > 0 ? "go" : "pending"
        var changes: [String: Any] = [key: counts[key] ?? 0, "status": status, "decision": decision]
        changes["completedAt"] = ["passed", "failed", "blocked"].contains(status) ? Delivery.iso(.now) : NSNull()
        await save(session, changes, reload)
    }

    private func signOff(_ session: DeliveryQaSession, _ decision: String, _ reload: () async -> Void) async {
        await save(session, ["decision": decision, "signedOffBy": model.user?.name ?? "", "signedOffById": model.user.map { $0.id as Any } ?? NSNull(),
                             "signedOffAt": Delivery.iso(.now), "completedAt": session.completedAt.map(Delivery.iso) ?? Delivery.iso(.now)], reload)
    }

    private func save(_ session: DeliveryQaSession, _ changes: [String: Any], _ reload: () async -> Void) async {
        busy = true
        error = nil
        info = nil
        defer { busy = false }
        do {
            let loaded = try await Delivery.payload(model, projectId, "qa-session", session.id, keys: Delivery.sessionKeys)
            var payload = loaded.payload
            let revision = loaded.revision
            for (key, value) in changes { payload[key] = value }
            var body: [String: Any] = ["payload": payload]
            if let revision { body["expectedRevision"] = revision }
            try await model.client.call("PUT", Delivery.path(projectId, "qa-session", session.id), body)
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func retest(_ session: DeliveryQaSession) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            var payload = try await Delivery.payload(model, projectId, "qa-session", session.id, keys: Delivery.sessionKeys).payload
            payload["retestOfSessionId"] = session.id
            payload["status"] = "running"
            payload["decision"] = "pending"
            for key in ["passed", "failed", "blocked", "skipped"] { payload[key] = 0 }
            for key in ["completedAt", "signedOffAt", "signedOffBy", "signedOffById"] { payload[key] = NSNull() }
            payload["startedAt"] = Delivery.iso(.now)
            try await model.client.call("PUT", Delivery.path(projectId, "qa-session", Delivery.newId("qa-session")), ["payload": payload])
            info = "Retest started. It's in QA sessions."
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func logTicket(_ session: DeliveryQaSession) async {
        busy = true
        error = nil
        defer { busy = false }
        let severity = session.failed + session.blocked > 1 || ["regression", "certification"].contains(session.scope) ? "urgent" : "high"
        let description = [
            "QA found \(session.failed) failed and \(session.blocked) blocked results on \(session.build) (\(session.platform), \(session.environment)).",
            session.notes.isEmpty ? "QA notes: No additional notes recorded." : "QA notes:\n\(session.notes)",
            "Acceptance criteria:\n- Reproduce or explain the failure.\n- Implement and verify the fix.\n- Retest the rebuild against the linked QA failure.",
        ].joined(separator: "\n\n")
        struct Created: Decodable { let id: String; let title: String }
        do {
            let ticket = try await model.client.call("POST", "/api/tickets", [
                "projectId": projectId, "title": "Fix QA failure: \(session.build) · \(session.scope)", "description": description,
                "priority": severity, "dueDate": NSNull(), "labels": ["qa", "qa-failure", "fix", session.scope, session.platform].filter { !$0.isEmpty },
                "assigneeId": (session.ownerId ?? model.user?.id).map { $0 as Any } ?? NSNull(),
            ], as: Created.self)
            let qa: [String: Any] = ["kind": "qa_session", "id": session.id, "projectId": projectId, "label": "\(session.build) QA"]
            let card: [String: Any] = ["kind": "ticket", "id": ticket.id, "projectId": projectId, "label": ticket.title]
            try? await model.client.call("POST", "/api/projects/\(projectId)/workflow-links", [
                "source": qa, "target": card, "relationship": "tracks", "description": "Fix work created from failed QA verification.", "critical": true,
            ])
            try? await model.client.call("POST", "/api/projects/\(projectId)/workflow-links", [
                "source": card, "target": qa, "relationship": "fixes", "description": "This ticket owns the fix for the linked QA failure.", "critical": true,
            ])
            info = "Fix ticket \"\(ticket.title)\" created."
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Releases

/// A project's releases, with the build each one ships.
struct ReleasesView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    @State private var creating = false

    var body: some View {
        Loader(load: { try await Delivery.list(model, projectId, "release", as: DeliveryRelease.self) }) { releases, reload in
            List {
                if releases.isEmpty { EmptyNote(text: "No releases yet") }
                ForEach(releases) { release in
                    NavigationLink(value: Route.release(projectId: projectId, id: release.id)) {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(release.title).font(.cBody).lineLimit(2)
                                Text("\(release.buildVersion) · \(release.platform)").font(.cCaption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                            Pill(text: release.statusLabel, color: release.status == "published" ? .green : release.status == "review" ? .orange : .secondary)
                        }
                    }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New release", systemImage: "plus") { creating = true } } }
            .sheet(isPresented: $creating) { ReleaseEditor(projectId: projectId) { await reload() } }
        }
        .navigationTitle("Releases")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ReleaseView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let releaseId: String

    @State private var confirmingPublish = false
    @State private var editing: DeliveryRelease?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Loader(load: { try await model.client.get(Delivery.path(projectId, "release", releaseId), as: DeliveryRelease.self) }) { release, reload in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(release.title).font(.cTitle)
                        Text("\(release.buildVersion) · \(release.platform) · QA \(release.qaStatus)").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    Pill(text: release.statusLabel, color: release.status == "published" ? .green : release.status == "review" ? .orange : .secondary)
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                NavigationLink(value: Route.build(projectId: projectId, id: release.buildId)) { Label("Open the build", systemImage: "hammer") }
                if !release.features.isEmpty { Section("New") { ForEach(release.features, id: \.self) { Text($0).font(.cCallout) } } }
                if !release.fixes.isEmpty { Section("Fixed") { ForEach(release.fixes, id: \.self) { Text($0).font(.cCallout) } } }
                if !release.knownIssues.isEmpty { Section("Known issues") { ForEach(release.knownIssues, id: \.self) { Text($0).font(.cCallout) } } }
                if let body = release.body.nonEmpty { Section("Notes") { Text(Format.markdown(body)).font(.cCallout) } }
                if release.status != "published" {
                    Section {
                        if release.status == "draft" {
                            Button("Send to review", systemImage: "paperplane") { Task { await setStatus(release, "review", reload) } }
                        } else {
                            Button("Publish release", systemImage: "shippingbox") { confirmingPublish = true }
                            Button("Back to draft", systemImage: "arrow.uturn.backward") { Task { await setStatus(release, "draft", reload) } }
                        }
                    } footer: {
                        Text("Publishing needs manage access, an approved build that passed QA, and every required release check. A published release can't be changed.")
                    }
                    .disabled(busy)
                }
            }
            .toolbar {
                if release.status != "published" {
                    ToolbarItem(placement: .topBarTrailing) { Button("Edit") { editing = release } }
                }
            }
            .sheet(item: $editing) { release in ReleaseEditor(projectId: projectId, release: release) { await reload() } }
            .confirmationDialog("Publish \(release.title)?", isPresented: $confirmingPublish, titleVisibility: .visible) {
                Button("Publish") { Task { await setStatus(release, "published", reload) } }
            } message: {
                Text("A published release can't be changed afterwards.")
            }
        }
        .navigationTitle("Release")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func setStatus(_ release: DeliveryRelease, _ status: String, _ reload: () async -> Void) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let loaded = try await Delivery.payload(model, projectId, "release", release.id, keys: Delivery.releaseKeys)
            var payload = loaded.payload
            let revision = loaded.revision
            payload["status"] = status
            var body: [String: Any] = ["payload": payload]
            if let revision { body["expectedRevision"] = revision }
            try await model.client.call("PUT", Delivery.path(projectId, "release", release.id), body)
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
