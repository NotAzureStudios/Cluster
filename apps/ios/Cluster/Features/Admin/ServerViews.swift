import SwiftUI

// The server from your phone: how it is, updating it, restarting it, backing it
// up, and what went wrong. It reads the same status the Server Manager shows.

struct ServerOverview: Decodable {
    struct Updates: Decodable { let state: String; let release: String?; let installAt: Date?; let problem: String? }
    struct Backup: Decodable { let state: String; let lastAt: Date?; let tested: Bool; let problem: String? }
    struct Storage: Decodable { let state: String; let freeBytes: Int64?; let totalBytes: Int64?; let fullInDays: Int?; let problem: String? }
    struct Access: Decodable { let state: String; let checkedAt: Date?; let certificateExpiresAt: Date?; let problem: String? }
    struct Problem: Decodable, Hashable { let at: Date; let title: String; let count: Int; let open: Bool }

    /// Older servers don't send these two.
    struct PC: Decodable { let state: String; let detail: String? }
    struct Work: Decodable {
        struct Item: Decodable, Hashable { let key: String; let label: String; let progress: Int? }
        let running: [Item]
        let queued: Int
        let pausedUntil: Date?
    }

    let version: String
    let startedAt: Date
    let address: String?
    let people: Int
    let updates: Updates
    let backup: Backup
    let storage: Storage
    let access: Access
    let problems: [Problem]
    let pc: PC?
    let work: Work?

    var host: String? { address.flatMap { URL(string: $0)?.host() } }
    var peopleOnline: String { people == 0 ? "Nobody online" : people == 1 ? "1 person online" : "\(people) people online" }
    var backupDetail: String {
        [backup.problem, backup.lastAt.map { "Backed up \(Format.relative($0))\(backup.tested ? ", tested" : "")" }].compactMap { $0 }.joined(separator: " ").nonEmpty ?? "No backup yet"
    }
    var storageDetail: String {
        guard let free = storage.freeBytes, let total = storage.totalBytes else { return storage.problem ?? "Not available" }
        let size = "\(free.formatted(.byteCount(style: .file))) free of \(total.formatted(.byteCount(style: .file)))"
        guard let days = storage.fullInDays else { return size }
        return "\(size), full in about \(days < 14 ? "\(max(days, 1)) day\(days == 1 ? "" : "s")" : "\((days + 3) / 7) weeks")"
    }
    var accessDetail: String {
        if let problem = access.problem { return problem }
        return access.certificateExpiresAt.map { "Reachable, certificate valid until \($0.formatted(.dateTime.month().day()))" } ?? "Reachable"
    }
}

struct ServerUpdate: Decodable {
    let state: String
    let message: String?
    let release: String?
    let available: Bool?
    let installSupported: Bool?
    let installBlocker: String?
    let step: String?
    let progress: Int?
    let wentBack: Bool?

    var moving: Bool { ["staging", "queued", "installing"].contains(state) }
}

private struct ReleaseNotes: Decodable {
    struct Release: Decodable, Identifiable { let version: String; let changes: [String]; var id: String { version } }
    let releases: [Release]
}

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

/// Where the server stands, for admins.
struct ServerView: View {
    @Environment(AppModel.self) private var model
    @State private var error: String?
    @State private var note: String?
    @State private var confirmingRestart = false
    @State private var backingUp = false
    @State private var checking = false
    @State private var restarting = false
    @State private var confirmingRetryAll = false

    private struct Snapshot {
        let overview: ServerOverview
        let owner: Bool
        let incidents: [IncidentList.Incident]
        let failed: [JobList.Job]
    }

    private struct Reply: Decodable { let owner: Bool?; let overview: ServerOverview }

    var body: some View {
        Loader(load: load) { snapshot, reload in
            let overview = snapshot.overview
            List {
                if let note { Label(note, systemImage: "checkmark.circle.fill").font(.cFootnote).foregroundStyle(.green) }
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: restarting ? "arrow.clockwise.circle.fill" : "checkmark.circle.fill")
                            .font(.title2).foregroundStyle(restarting ? .orange : .green)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(restarting ? "Restarting" : "Running").font(.cHeadline)
                            Text(["Cluster \(overview.version)", overview.host, overview.peopleOnline].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                        }
                        Spacer(minLength: 0)
                    }
                }
                Section {
                    NavigationLink { ServerUpdateView(owner: snapshot.owner, installed: overview.version) } label: {
                        ServerRow(title: "Updates", detail: Self.updateDetail(overview.updates), warn: overview.updates.state == "warn")
                    }
                    HStack {
                        ServerRow(title: "Backup", detail: overview.backupDetail, warn: overview.backup.state == "warn")
                        Spacer(minLength: 8)
                        if backingUp { ProgressView() } else {
                            Button("Back up") { Task { await backUp(reload) } }.buttonStyle(.borderless).font(.cBody)
                        }
                    }
                    ServerRow(title: "Storage", detail: overview.storageDetail, warn: overview.storage.state == "warn")
                    HStack {
                        ServerRow(title: "Outside access", detail: overview.accessDetail, warn: overview.access.state == "warn")
                        Spacer(minLength: 8)
                        if checking { ProgressView() } else {
                            Button("Test") { Task { await check(reload) } }.buttonStyle(.borderless).font(.cBody)
                        }
                    }
                }
                if let pc = overview.pc, let detail = pc.detail {
                    Section { ServerRow(title: "This PC", detail: detail, warn: pc.state == "warn") }
                }
                if let work = overview.work { working(work, reload) }
                Section {
                    Button("Restart Cluster", systemImage: "arrow.clockwise") { confirmingRestart = true }.disabled(restarting)
                }
                if !overview.problems.isEmpty {
                    Section("Today's problems") {
                        ForEach(overview.problems, id: \.self) { problem in
                            HStack(alignment: .firstTextBaseline) {
                                Text(problem.count > 1 ? "\(problem.title) (\(problem.count) times)" : problem.title).font(.cBody)
                                Spacer()
                                Text(Format.relative(problem.at)).font(.cCaption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                incidents(snapshot.incidents, reload)
                failedWork(snapshot.failed, reload)
            }
            .alert("Restart Cluster?", isPresented: $confirmingRestart) {
                Button("Cancel", role: .cancel) {}
                Button("Restart", role: .destructive) { Task { await restart(reload) } }
            } message: { Text("\(overview.peopleOnline). It's back in about a minute.") }
            .confirmationDialog("Retry failed background work?", isPresented: $confirmingRetryAll, titleVisibility: .visible) {
                Button("Retry up to 25") { Task { await post("/api/admin/operations/jobs/retry-failed", ["limit": 25], reload) } }
            }
        }
        .errorNotice($error)
        .navigationTitle("Server")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func working(_ work: ServerOverview.Work, _ reload: @escaping () async -> Void) -> some View {
        Section {
            ForEach(work.running, id: \.self) { item in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(item.label).font(.cBody)
                        Spacer()
                        if let progress = item.progress { Text("\(progress)%").font(.cCaption).foregroundStyle(.secondary).monospacedDigit() }
                    }
                    if let progress = item.progress { ProgressView(value: Double(min(max(progress, 0), 100)), total: 100).tint(.clusterAccent) }
                }
            }
            if work.pausedUntil == nil {
                Button("Pause heavy work for an hour", systemImage: "pause.circle") { Task { await hold(60, reload) } }
            } else {
                Button("Resume", systemImage: "play.circle") { Task { await hold(nil, reload) } }
            }
        } header: {
            Text("Working on")
        } footer: {
            if let until = work.pausedUntil { Text("Paused until \(until.formatted(date: .omitted, time: .shortened)).") }
            else if work.queued > 0 { Text("\(work.queued) waiting.") }
        }
    }

    /// Conversions, previews and syncing wait; what's running finishes.
    private func hold(_ minutes: Int?, _ reload: () async -> Void) async {
        note = nil
        do {
            if let minutes { try await model.client.call("POST", "/api/admin/server-work/pause", ["minutes": minutes]) }
            else { try await model.client.call("POST", "/api/admin/server-work/resume") }
            try? await model.client.call("POST", "/api/admin/server-overview/check")
            error = nil
        } catch { self.error = error.localizedDescription }
        await reload()
    }

    @ViewBuilder
    private func incidents(_ incidents: [IncidentList.Incident], _ reload: @escaping () async -> Void) -> some View {
        if !incidents.isEmpty {
            Section("Open incidents") {
                ForEach(incidents) { incident in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(incident.title).font(.cBody).lineLimit(2)
                            Spacer()
                            Pill(text: incident.severity.capitalized, color: ["critical", "high", "sev1", "sev2"].contains(incident.severity) ? .red : .orange)
                        }
                        if let summary = incident.summary?.nonEmpty { Text(summary).font(.cCaption).foregroundStyle(.secondary).lineLimit(4) }
                        Text([incident.openedAt.map { "Opened \(Format.relative($0))" }, incident.ownerName, incident.acknowledgedAt == nil ? nil : "Acknowledged"]
                            .compactMap { $0 }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                    }
                    .swipeActions { if incident.acknowledgedAt == nil { acknowledge(incident, reload).tint(.clusterAccent) } }
                    .contextMenu { if incident.acknowledgedAt == nil { acknowledge(incident, reload) } }
                }
            }
        }
    }

    private func acknowledge(_ incident: IncidentList.Incident, _ reload: @escaping () async -> Void) -> some View {
        Button("Acknowledge", systemImage: "hand.raised") { Task { await post("/api/admin/operations/incidents/\(incident.id)/acknowledge", [:], reload) } }
    }

    @ViewBuilder
    private func failedWork(_ jobs: [JobList.Job], _ reload: @escaping () async -> Void) -> some View {
        if !jobs.isEmpty {
            Section("Failed background work") {
                ForEach(jobs) { job in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(job.type.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: ".", with: " ").capitalized).font(.cBody)
                        Text([job.attempts.map { "Tried \($0) time\($0 == 1 ? "" : "s")" }, job.updatedAt.map { Format.relative($0) }]
                            .compactMap { $0 }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                        if let message = job.lastError?.nonEmpty { Text(message).font(.cCaption).foregroundStyle(.red).lineLimit(3) }
                    }
                    .swipeActions { retry(job, reload).tint(.clusterAccent) }
                    .contextMenu { retry(job, reload) }
                }
                if jobs.count > 1 { Button("Retry all failed", systemImage: "arrow.clockwise.circle") { confirmingRetryAll = true } }
            }
        }
    }

    private func retry(_ job: JobList.Job, _ reload: @escaping () async -> Void) -> some View {
        Button("Retry", systemImage: "arrow.clockwise") { Task { await post("/api/admin/operations/jobs/\(job.id)/retry", [:], reload) } }
    }

    private func load() async throws -> Snapshot {
        let api = model.client
        async let incidents = try? api.get("/api/admin/operations/incidents?limit=50", as: IncidentList.self)
        async let jobs = try? api.get("/api/admin/operations/jobs?status=failed&limit=50", as: JobList.self)
        let reply = try await api.get("/api/admin/server-overview", as: Reply.self)
        let open = (await incidents?.incidents ?? []).filter { !["resolved", "closed"].contains($0.status) }
        return Snapshot(overview: reply.overview, owner: reply.owner == true, incidents: open, failed: await jobs?.jobs ?? [])
    }

    private func post(_ path: String, _ body: [String: Any], _ reload: () async -> Void) async {
        note = nil
        do { try await model.client.call("POST", path, body); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }

    private func backUp(_ reload: () async -> Void) async {
        struct Result: Decodable { let ok: Bool?; let error: String? }
        backingUp = true; error = nil; note = nil
        defer { backingUp = false }
        do {
            let result = try await model.client.call("POST", "/api/admin/backups/now", [:], as: Result.self)
            if result.ok == false { error = result.error ?? "The backup didn't finish." } else { note = "Backed up" }
            try? await model.client.call("POST", "/api/admin/server-overview/check")
        } catch { self.error = error.localizedDescription }
        await reload()
    }

    private func check(_ reload: () async -> Void) async {
        checking = true
        defer { checking = false }
        await post("/api/admin/server-overview/check", [:], reload)
    }

    private func restart(_ reload: () async -> Void) async {
        error = nil; note = nil
        do {
            let credential = try await Identity.credential(model.client, purpose: "apply_server_configuration", title: "Restart Cluster")
            try await model.client.call("POST", "/api/server-config/restart", ["securityPin": credential, "confirmation": "RESTART CLUSTER SERVER"])
        } catch {
            if !Identity.wasCancelled(error) { self.error = error.localizedDescription }
            return
        }
        restarting = true
        defer { restarting = false }
        if await Self.waitForServer(model.client) { note = "Cluster restarted" } else { error = "Cluster isn't answering yet." }
        await reload()
    }

    /// Waits for the server to go away and come back, for up to five minutes.
    static func waitForServer(_ api: ClusterAPI) async -> Bool {
        var wentAway = false
        for attempt in 0..<100 {
            try? await Task.sleep(for: .seconds(3))
            if Task.isCancelled { return false }
            do {
                try await api.call("GET", "/health")
                // It can be back before a check ever misses it.
                if wentAway || attempt > 20 { return true }
            } catch { wentAway = true }
        }
        return false
    }

    static func updateDetail(_ updates: ServerOverview.Updates) -> String {
        if let problem = updates.problem { return problem }
        guard let release = updates.release, let at = updates.installAt else { return "Up to date" }
        return "\(release) installs \(at.formatted(.relative(presentation: .named)))"
    }
}

private struct ServerRow: View {
    let title: String
    let detail: String
    let warn: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: warn ? "exclamationmark.triangle.fill" : "checkmark.circle.fill").foregroundStyle(warn ? .orange : .green)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.cBody)
                Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(3)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// What a waiting update brings, and installing it.
struct ServerUpdateView: View {
    @Environment(AppModel.self) private var model
    let owner: Bool
    let installed: String

    @State private var status: ServerUpdate?
    @State private var available: ServerUpdate?
    @State private var notes: [ReleaseNotes.Release] = []
    @State private var loading = true
    @State private var error: String?
    @State private var asking = false
    @State private var working: String?

    private var release: String? { available?.release ?? (status?.state == "verified" ? status?.release : nil) }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(title).font(.cHeadline)
                    if let detail { Text(detail).font(.cCaption).foregroundStyle(.secondary) }
                    if working != nil || status?.moving == true {
                        ProgressView(value: Double(status?.progress ?? 0), total: 100).tint(.clusterAccent)
                    }
                }
                if working == nil, status?.moving != true {
                    if release != nil {
                        Button("Update now", systemImage: "arrow.down.circle.fill") { asking = true }
                            .disabled(!owner || status?.installBlocker != nil)
                    } else {
                        Button("Check for updates", systemImage: "arrow.clockwise") { Task { await refresh(check: true) } }.disabled(loading)
                    }
                }
            } footer: {
                if release != nil, !owner { Text("Only an owner can update the server.") }
                else if let blocker = status?.installBlocker { Text(blocker) }
            }
            ForEach(notes) { release in
                Section("What's new in \(release.version)") {
                    ForEach(release.changes, id: \.self) { Text($0).font(.cBody) }
                }
            }
        }
        .clusterScreen()
        .errorNotice($error)
        .navigationTitle("Updates")
        .navigationBarTitleDisplayMode(.inline)
        .task { await refresh(check: true) }
        .refreshable { await refresh(check: true) }
        .alert("Update to \(release ?? "the new version")?", isPresented: $asking) {
            Button("Cancel", role: .cancel) {}
            Button("Update") { Task { await update() } }
        } message: { Text("Cluster backs up, installs and restarts. It's offline for a few minutes.") }
    }

    private var title: String {
        if let working { return working }
        if loading { return "Checking for updates" }
        if status?.moving == true { return status?.step?.nonEmpty ?? "Updating" }
        if let release { return "Cluster \(release) is ready" }
        return "Cluster \(installed) is up to date"
    }

    private var detail: String? {
        guard !loading, working == nil else { return nil }
        guard let status else { return "This server is updated from the computer it runs on." }
        return ["blocked", "failed", "recovered"].contains(status.state) ? status.message : nil
    }

    private func refresh(check: Bool) async {
        loading = true
        defer { loading = false }
        let api = model.client
        // Only an installed Windows server updates itself; others answer 409.
        status = try? await api.get("/api/admin/server-updates/status", as: ServerUpdate.self)
        guard status != nil else { available = nil; return }
        if check, let latest = try? await api.get("/api/admin/server-updates/check", as: ServerUpdate.self) {
            available = latest.available == true && latest.release != status?.release ? latest : nil
        }
        let path = "/api/admin/server-updates/notes" + (release.map { "?to=\($0)" } ?? "")
        notes = (try? await api.get(path, as: ReleaseNotes.self))?.releases ?? []
    }

    /// Downloads if needed, then installs, then waits for the server to return.
    private func update() async {
        let api = model.client
        error = nil
        defer { working = nil }
        // A typed PIN covers both steps. Face ID answers for one at a time.
        var credential = ""
        func confirm() async throws {
            if credential.isEmpty || credential.hasPrefix("bk1.") { credential = try await Identity.credential(api, purpose: "apply_server_configuration", title: "Update Cluster") }
        }
        do {
            if status?.state != "verified" || available != nil {
                try await confirm()
                working = "Downloading"
                try await api.call("POST", "/api/admin/server-updates/stage", ["securityPin": credential, "confirmation": "DOWNLOAD SIGNED SERVER UPDATE"])
                for _ in 0..<400 {
                    try await Task.sleep(for: .seconds(3))
                    status = try await api.get("/api/admin/server-updates/status", as: ServerUpdate.self)
                    if status?.state != "staging" { break }
                }
                guard status?.state == "verified" else { error = status?.message ?? "The download didn't finish."; return }
                available = nil
                if let blocker = status?.installBlocker { error = blocker; return }
            }
            try await confirm()
            working = "Installing"
            try await api.call("POST", "/api/admin/server-updates/install", ["securityPin": credential, "confirmation": "INSTALL SIGNED SERVER UPDATE"])
        } catch is CancellationError { return } catch { if !Identity.wasCancelled(error) { self.error = error.localizedDescription }; return }
        // Offline is part of it: keep asking until the server says how it went.
        for _ in 0..<600 {
            try? await Task.sleep(for: .seconds(3))
            if Task.isCancelled { return }
            guard let now = try? await api.get("/api/admin/server-updates/status", as: ServerUpdate.self) else { working = "Restarting"; continue }
            status = now
            working = now.step?.nonEmpty ?? "Installing"
            if !now.moving { break }
        }
        if let status, status.state != "installed" { error = status.message ?? "The update didn't finish." }
        await refresh(check: false)
    }
}
