import SwiftUI

// MARK: New build

private struct SourceOptions: Decodable {
    struct Repository: Decodable, Identifiable {
        struct Branch: Decodable, Identifiable { let id: String; let name: String; let isDefault: Bool? }
        struct Commit: Decodable, Identifiable { let id: String; let revision: String; let shortRevision: String?; let message: String?; let authorName: String?; let committedAt: Date?; let branchNames: [String]? }
        struct Review: Decodable, Identifiable { let id: String; let title: String; let sourceBranch: String?; let sourceRevision: String?; let mergedRevision: String?; let status: String? }
        let repositoryId: String
        let name: String
        let defaultBranch: String
        let branches: [Branch]
        let commits: [Commit]
        let reviews: [Review]
        var id: String { repositoryId }
    }
    let repositories: [Repository]
}

/// A build made from a commit in the project's repository, the way the web makes one.
struct NewBuildView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectId: String
    var saved: () async -> Void = {}

    static let lanes = [("internal", "Internal"), ("playtest", "Playtest"), ("qa", "QA"), ("rc", "Release candidate"), ("launch", "Launch")]
    static let platforms = ["Windows", "Linux", "macOS", "Android", "iOS", "Console", "Editor-only", "Web"]

    @State private var options: SourceOptions?
    @State private var repositoryId = ""
    @State private var branch = ""
    @State private var revision = ""
    @State private var reviewId = ""
    @State private var title = ""
    @State private var version = ""
    @State private var lane = "internal"
    @State private var platform = "Windows"
    @State private var artifactUrl = ""
    @State private var changelog = ""
    @State private var people: [Profile] = []
    @State private var ownerId = ""
    @State private var busy = false
    @State private var error: String?

    private var repository: SourceOptions.Repository? { options?.repositories.first { $0.repositoryId == repositoryId } }

    var body: some View {
        NavigationStack {
            Form {
                if let options, options.repositories.isEmpty {
                    Section { Text("This project has no repository linked yet. Link one on the web to make builds from its commits.").font(.cFootnote) }
                } else if options == nil && error == nil {
                    ProgressView()
                } else {
                    Section {
                        TextField("Build title", text: $title).font(.cHeadline)
                        TextField("Version, like 1.4.0", text: $version)
                        Picker("Lane", selection: $lane) { ForEach(Self.lanes, id: \.0) { Text($0.1).tag($0.0) } }
                        Picker("Platform", selection: $platform) { ForEach(Self.platforms, id: \.self) { Text($0).tag($0) } }
                    }
                    Section("Source") {
                        if (options?.repositories.count ?? 0) > 1 {
                            Picker("Repository", selection: $repositoryId) { ForEach(options?.repositories ?? []) { Text($0.name).tag($0.repositoryId) } }
                        }
                        if let repository {
                            Picker("Branch", selection: $branch) { ForEach(repository.branches) { Text($0.name).tag($0.name) } }
                            let commits = repository.commits.filter { ($0.branchNames ?? []).isEmpty || ($0.branchNames ?? []).contains(branch) }.prefix(40)
                            Picker("Commit", selection: $revision) {
                                ForEach(Array(commits)) { commit in
                                    Text("\(commit.shortRevision ?? String(commit.revision.prefix(8))) \(commit.message?.components(separatedBy: "\n").first ?? "")").tag(commit.revision)
                                }
                            }
                            let reviews = repository.reviews.filter { [$0.sourceRevision, $0.mergedRevision].contains(revision) }
                            if !reviews.isEmpty {
                                Picker("Code review", selection: $reviewId) {
                                    Text("None").tag("")
                                    ForEach(reviews) { Text($0.title).tag($0.id) }
                                }
                            }
                        }
                    }
                    Section {
                        Picker("Owner", selection: $ownerId) {
                            Text("No one").tag("")
                            ForEach(people) { Text($0.name).tag($0.id) }
                        }
                        TextField("Link to the file", text: $artifactUrl).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("What changed", text: $changelog, axis: .vertical).lineLimit(3...12)
                    }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("New build")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Creating…" : "Create") { Task { await create() } }
                        .disabled(busy || title.nonEmpty == nil || revision.isEmpty || branch.isEmpty)
                }
            }
            .task { await load() }
            .onChange(of: repositoryId) { _, _ in pickDefaults() }
            .onChange(of: branch) { _, _ in
                revision = repository?.commits.first { ($0.branchNames ?? []).isEmpty || ($0.branchNames ?? []).contains(branch) }?.revision ?? ""
            }
        }
    }

    private func load() async {
        async let everyone = Assignable.load(model)
        do {
            options = try await model.client.get("/api/projects/\(projectId)/delivery/source-options", as: SourceOptions.self)
            repositoryId = options?.repositories.first?.repositoryId ?? ""
            pickDefaults()
        } catch {
            self.error = error.localizedDescription
        }
        people = await everyone
        ownerId = model.user?.id ?? ""
    }

    private func pickDefaults() {
        guard let repository else { return }
        branch = repository.branches.first { $0.isDefault == true }?.name ?? repository.branches.first { $0.name == repository.defaultBranch }?.name ?? repository.branches.first?.name ?? ""
        revision = repository.commits.first { ($0.branchNames ?? []).isEmpty || ($0.branchNames ?? []).contains(branch) }?.revision ?? ""
    }

    private func create() async {
        busy = true
        error = nil
        defer { busy = false }
        let payload: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespaces), "version": version.nonEmpty ?? "unversioned", "lane": lane, "platform": platform,
            "sourceRepositoryId": repositoryId, "sourceBranch": branch, "sourceRevision": revision,
            "sourceReviewId": reviewId.isEmpty ? NSNull() : reviewId as Any, "artifactUrl": artifactUrl.trimmingCharacters(in: .whitespaces),
            "changelog": changelog, "channel": lane == "release" ? "release" : "internal", "buildNumber": "", "createdBy": model.user?.name ?? "",
            "ownerId": ownerId.isEmpty ? NSNull() : ownerId as Any, "reviewerIds": [String](), "fileSize": "", "checksum": "", "signed": false, "pinned": false,
            "promotedAt": NSNull(), "testedPlatforms": [String](), "expiresAt": NSNull(), "platformKey": "", "metadata": [String: String](),
        ]
        do {
            try await model.client.call("PUT", Delivery.path(projectId, "build", Delivery.newId("build")), ["payload": payload])
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Edit build

/// A build's details. Its source can't change, as on the web.
struct BuildEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let build: DeliveryBuild
    let saved: () async -> Void

    static let channels = ["nightly", "internal", "alpha", "beta", "rc", "release"]

    @State private var title: String
    @State private var version: String
    @State private var platform: String
    @State private var channel: String
    @State private var buildNumber: String
    @State private var artifactUrl: String
    @State private var changelog: String
    @State private var fileSize: String
    @State private var signed: Bool
    @State private var tested = ""
    @State private var checksum = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingDelete = false

    init(build: DeliveryBuild, saved: @escaping () async -> Void) {
        self.build = build
        self.saved = saved
        _title = State(initialValue: build.title)
        _version = State(initialValue: build.version)
        _platform = State(initialValue: build.platform)
        _channel = State(initialValue: build.channel ?? "internal")
        _buildNumber = State(initialValue: build.buildNumber ?? "")
        _artifactUrl = State(initialValue: build.artifactUrl ?? "")
        _changelog = State(initialValue: build.changelog ?? "")
        _fileSize = State(initialValue: build.fileSize ?? "")
        _signed = State(initialValue: build.signed == true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title).font(.cHeadline)
                    TextField("Version", text: $version)
                    TextField("Build number", text: $buildNumber)
                    TextField("Platform", text: $platform)
                    Picker("Channel", selection: $channel) { ForEach(Self.channels, id: \.self) { Text($0 == "rc" ? "RC" : $0.capitalized).tag($0) } }
                }
                Section("File") {
                    TextField("Link to the file", text: $artifactUrl).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Size, like 2.3 GB", text: $fileSize)
                    TextField("Checksum", text: $checksum).font(.system(.footnote, design: .monospaced)).textInputAutocapitalization(.never)
                    Toggle("Signed", isOn: $signed)
                    TextField("Tested on, separated by commas", text: $tested)
                }
                Section("What changed") { TextField("Changes", text: $changelog, axis: .vertical).lineLimit(3...14) }
                if build.approval != "approved" {
                    Section { Button("Delete build", role: .destructive) { confirmingDelete = true } }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("Edit build")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(busy || title.nonEmpty == nil || version.nonEmpty == nil)
                }
            }
            .task {
                if let raw = try? await model.client.json(Delivery.path(build.projectId, "build", build.id)) {
                    checksum = raw["checksum"] as? String ?? ""
                    tested = (raw["testedPlatforms"] as? [String] ?? []).joined(separator: ", ")
                }
            }
            .confirmationDialog("Delete \(build.version)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        let payload: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespaces), "version": version.trimmingCharacters(in: .whitespaces), "platform": platform,
            "channel": channel, "buildNumber": buildNumber, "artifactUrl": artifactUrl.trimmingCharacters(in: .whitespaces), "changelog": changelog,
            "fileSize": fileSize, "checksum": checksum, "signed": signed,
            "testedPlatforms": tested.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
        ]
        do {
            try await model.client.call("PUT", Delivery.path(build.projectId, "build", build.id), ["payload": payload, "expectedRevision": build.revision])
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        do {
            try await model.client.call("DELETE", Delivery.path(build.projectId, "build", build.id))
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Releases

/// Write a release, or change one that isn't published yet.
struct ReleaseEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectId: String
    var release: DeliveryRelease? = nil
    var saved: () async -> Void = {}

    @State private var builds: [DeliveryBuild] = []
    @State private var buildId = ""
    @State private var title = ""
    @State private var features = ""
    @State private var fixes = ""
    @State private var issues = ""
    @State private var notes = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingDelete = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Release title", text: $title).font(.cHeadline)
                    if release == nil {
                        Picker("Build", selection: $buildId) {
                            ForEach(builds) { Text("\($0.version) · \($0.platform)").tag($0.id) }
                        }
                    } else if let release {
                        LabeledContent("Build", value: "\(release.buildVersion) · \(release.platform)")
                    }
                }
                Section {
                    TextField("New, one per line", text: $features, axis: .vertical).lineLimit(2...10)
                } header: { Text("New") }
                Section("Fixed") { TextField("Fixes, one per line", text: $fixes, axis: .vertical).lineLimit(2...10) }
                Section("Known issues") { TextField("Known issues, one per line", text: $issues, axis: .vertical).lineLimit(1...8) }
                Section("Notes") { TextField("Release notes", text: $notes, axis: .vertical).lineLimit(3...14) }
                if release != nil {
                    Section { Button("Delete release", role: .destructive) { confirmingDelete = true } }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle(release == nil ? "New release" : "Edit release")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(busy || title.nonEmpty == nil || (release == nil && buildId.isEmpty))
                }
            }
            .task {
                if let release {
                    title = release.title
                    features = release.features.joined(separator: "\n")
                    fixes = release.fixes.joined(separator: "\n")
                    issues = release.knownIssues.joined(separator: "\n")
                    notes = release.body
                } else {
                    builds = (try? await Delivery.list(model, projectId, "build", as: DeliveryBuild.self)) ?? []
                    buildId = builds.first?.id ?? ""
                }
            }
            .confirmationDialog("Delete \(title)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
    }

    private static func lines(_ text: String) -> [String] {
        text.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        let payload: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespaces), "buildId": release?.buildId ?? buildId,
            "features": Self.lines(features), "fixes": Self.lines(fixes), "knownIssues": Self.lines(issues), "body": notes,
            "status": release?.status ?? "draft",
        ]
        var body: [String: Any] = ["payload": payload]
        if let revision = release?.revision { body["expectedRevision"] = revision }
        do {
            try await model.client.call("PUT", Delivery.path(projectId, "release", release?.id ?? Delivery.newId("release")), body)
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        guard let release else { return }
        do {
            try await model.client.call("DELETE", Delivery.path(projectId, "release", release.id))
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: QA plans

struct DeliveryQaPlan: Decodable, Identifiable {
    let id: String
    let title: String
    let buildId: String
    let platform: String
    let status: String
    let dueDate: Date?
    let revision: Int
}

/// One test in a plan. Fields the phone doesn't edit are kept as they came.
struct PlanCase: Identifiable {
    var id: String
    var title: String
    var expected: String
    var status: String
    var notes: String
    var priority: String
    var steps: String
    var raw: [String: Any]

    init(raw: [String: Any]) {
        self.raw = raw
        id = raw["id"] as? String ?? Delivery.newId("case")
        title = raw["title"] as? String ?? ""
        expected = raw["expected"] as? String ?? ""
        status = raw["status"] as? String ?? "not-run"
        notes = raw["notes"] as? String ?? ""
        priority = raw["priority"] as? String ?? "medium"
        steps = (raw["steps"] as? [String] ?? []).joined(separator: "\n")
    }

    var json: [String: Any] {
        var out = raw
        out["id"] = id
        out["title"] = title
        out["expected"] = expected
        out["status"] = status
        out["notes"] = notes
        out["priority"] = priority
        out["steps"] = steps.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        out["updatedAt"] = Delivery.iso(.now)
        return out
    }
}

/// A project's QA plans: which tests to run on a build, and how each went.
struct QaPlansView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    @State private var editing: DeliveryQaPlan?
    @State private var creating = false

    var body: some View {
        Loader(load: { try await Delivery.list(model, projectId, "qa-plan", as: DeliveryQaPlan.self) }) { plans, reload in
            List {
                if plans.isEmpty { EmptyNote(text: "No QA plans yet") }
                ForEach(plans) { plan in
                    Button { editing = plan } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(plan.title).font(.cBody).foregroundStyle(.primary)
                                Text([plan.platform, plan.dueDate.map { "Due \(Format.due($0))" }].compactMap { $0 }.joined(separator: " · "))
                                    .font(.cCaption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                            Pill(text: plan.status.capitalized, color: plan.status == "passed" ? .green : plan.status == "failed" ? .red : .secondary)
                        }
                    }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New QA plan", systemImage: "plus") { creating = true } } }
            .sheet(item: $editing) { plan in QaPlanEditor(projectId: projectId, planId: plan.id) { await reload() } }
            .sheet(isPresented: $creating) { QaPlanEditor(projectId: projectId) { await reload() } }
        }
        .navigationTitle("QA plans")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct QaPlanEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectId: String
    var planId: String? = nil
    var saved: () async -> Void = {}

    static let statuses = ["draft", "ready", "running", "passed", "failed", "blocked"]
    static let caseStatuses = [("not-run", "Not run"), ("passed", "Passed"), ("failed", "Failed"), ("blocked", "Blocked"), ("skipped", "Skipped")]

    @State private var raw: [String: Any] = [:]
    @State private var builds: [DeliveryBuild] = []
    @State private var people: [Profile] = []
    @State private var title = ""
    @State private var buildId = ""
    @State private var platform = ""
    @State private var environment = ""
    @State private var suite = "general"
    @State private var status = "draft"
    @State private var ownerId = ""
    @State private var hasDue = false
    @State private var due = Date.now.addingTimeInterval(7 * 86_400)
    @State private var cases: [PlanCase] = []
    @State private var revision: Int?
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingDelete = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Plan title", text: $title).font(.cHeadline)
                    if planId == nil {
                        Picker("Build", selection: $buildId) { ForEach(builds) { Text("\($0.version) · \($0.platform)").tag($0.id) } }
                    }
                    TextField("Platform", text: $platform)
                    TextField("Environment", text: $environment)
                    TextField("Suite", text: $suite)
                    Picker("Status", selection: $status) { ForEach(Self.statuses, id: \.self) { Text($0.capitalized).tag($0) } }
                    Picker("Owner", selection: $ownerId) {
                        Text("No one").tag("")
                        ForEach(people) { Text($0.name).tag($0.id) }
                    }
                    Toggle("Due date", isOn: $hasDue.animation())
                    if hasDue { DatePicker("Due", selection: $due, displayedComponents: .date) }
                }
                Section {
                    ForEach($cases) { $item in
                        NavigationLink {
                            Form {
                                TextField("Test", text: $item.title)
                                TextField("Steps, one per line", text: $item.steps, axis: .vertical).lineLimit(2...10)
                                TextField("Expected result", text: $item.expected, axis: .vertical).lineLimit(1...6)
                                Picker("Result", selection: $item.status) { ForEach(Self.caseStatuses, id: \.0) { Text($0.1).tag($0.0) } }
                                Picker("Priority", selection: $item.priority) {
                                    Text("Low").tag("low"); Text("Medium").tag("medium"); Text("High").tag("high"); Text("Urgent").tag("urgent")
                                }
                                TextField("Notes", text: $item.notes, axis: .vertical).lineLimit(1...6)
                            }
                            .navigationTitle(item.title.nonEmpty ?? "Test")
                        } label: {
                            HStack {
                                Text(item.title.nonEmpty ?? "Untitled test").lineLimit(2)
                                Spacer()
                                Text(Self.caseStatuses.first { $0.0 == item.status }?.1 ?? item.status).font(.cCaption)
                                    .foregroundStyle(item.status == "passed" ? .green : item.status == "failed" ? .red : .secondary)
                            }
                        }
                    }
                    .onDelete { cases.remove(atOffsets: $0) }
                    .onMove { cases.move(fromOffsets: $0, toOffset: $1) }
                    Button("Add a test", systemImage: "plus") { cases.append(PlanCase(raw: ["title": "New test", "status": "not-run"])) }
                } header: {
                    Text("Tests")
                } footer: {
                    Text("\(cases.filter { $0.status == "passed" }.count) of \(cases.count) passed")
                }
                if planId != nil {
                    Section { Button("Delete plan", role: .destructive) { confirmingDelete = true } }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .disabled(!loaded)
            .clusterScreen()
            .navigationTitle(planId == nil ? "New QA plan" : "QA plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(busy || !loaded || title.nonEmpty == nil || buildId.isEmpty)
                }
            }
            .task { await load() }
            .confirmationDialog("Delete \(title)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
    }

    private func load() async {
        async let everyone = Assignable.load(model)
        if let planId, let current = try? await model.client.json(Delivery.path(projectId, "qa-plan", planId)) {
            raw = current
            title = current["title"] as? String ?? ""
            buildId = current["buildId"] as? String ?? ""
            platform = current["platform"] as? String ?? ""
            environment = current["environment"] as? String ?? ""
            suite = current["suite"] as? String ?? "general"
            status = current["status"] as? String ?? "draft"
            ownerId = current["ownerId"] as? String ?? ""
            if let text = current["dueDate"] as? String, let date = ClusterDate.parse(text) { hasDue = true; due = date }
            cases = (current["cases"] as? [[String: Any]] ?? []).map(PlanCase.init(raw:))
            revision = (current["revision"] as? NSNumber)?.intValue
        } else {
            builds = (try? await Delivery.list(model, projectId, "build", as: DeliveryBuild.self)) ?? []
            buildId = builds.first?.id ?? ""
            platform = builds.first?.platform ?? ""
        }
        people = await everyone
        loaded = true
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        let owner = people.first { $0.id == ownerId }
        let payload: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespaces), "buildId": buildId, "platform": platform.nonEmpty ?? "Unspecified",
            "configuration": raw["configuration"] as? String ?? "default", "suite": suite.nonEmpty ?? "general", "environment": environment,
            "dueDate": hasDue ? Delivery.iso(due) as Any : NSNull(), "template": raw["template"] as? String ?? "custom",
            "owner": owner?.name ?? "", "ownerId": ownerId.isEmpty ? NSNull() : ownerId as Any, "testerIds": raw["testerIds"] as? [String] ?? [],
            "status": status, "cases": cases.map(\.json),
        ]
        var body: [String: Any] = ["payload": payload]
        if let revision { body["expectedRevision"] = revision }
        do {
            try await model.client.call("PUT", Delivery.path(projectId, "qa-plan", planId ?? Delivery.newId("qa-plan")), body)
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        guard let planId else { return }
        do {
            try await model.client.call("DELETE", Delivery.path(projectId, "qa-plan", planId))
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
