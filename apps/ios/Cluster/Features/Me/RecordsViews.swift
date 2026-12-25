import SwiftUI
import UIKit

// MARK: Policies

/// A studio policy version you're asked to accept.
struct PolicyEntry: Decodable, Identifiable {
    struct Policy: Decodable { let id: String; let title: String; let summary: String? }
    struct Version: Decodable { let id: String; let versionLabel: String?; let bodyMarkdown: String?; let acceptanceMode: String }
    struct Acceptance: Decodable { let acceptedAt: Date?; let acceptanceMode: String? }
    let policy: Policy
    let version: Version
    let accepted: Bool
    let acceptance: Acceptance?
    var id: String { version.id }
}

private struct RequiredPolicies: Decodable { let policies: [PolicyEntry] }

/// Policies to read and accept, or one policy when `policyId` is set.
struct PoliciesView: View {
    @Environment(AppModel.self) private var model
    var policyId: String? = nil

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio-policies/required", as: RequiredPolicies.self).policies }) { policies, reload in
            let shown = policyId.map { id in policies.filter { $0.policy.id == id } } ?? policies
            if policyId != nil, let entry = shown.first {
                PolicyDetail(entry: entry, reload: reload)
            } else {
                List {
                    if shown.isEmpty { EmptyNote(text: "No policies to accept") }
                    let open = shown.filter { !$0.accepted }
                    let done = shown.filter(\.accepted)
                    if !open.isEmpty {
                        Section("To accept") {
                            ForEach(open) { entry in
                                NavigationLink { PolicyDetail(entry: entry, reload: reload) } label: { PolicyRow(entry: entry) }
                            }
                        }
                    }
                    if !done.isEmpty {
                        Section("Accepted") {
                            ForEach(done) { entry in
                                NavigationLink { PolicyDetail(entry: entry, reload: reload) } label: { PolicyRow(entry: entry) }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Policies")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct PolicyRow: View {
    let entry: PolicyEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(entry.policy.title).font(.cBody)
            Text([entry.version.versionLabel, entry.accepted ? "Accepted" : nil].compactMap { $0 }.joined(separator: " · "))
                .font(.cCaption).foregroundStyle(.secondary)
        }
    }
}

/// The policy text and the way this version asks you to accept it.
struct PolicyDetail: View {
    @Environment(AppModel.self) private var model
    let entry: PolicyEntry
    let reload: () async -> Void

    @State private var initials = ""
    @State private var signature = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.policy.title).font(.cTitle)
                    if let label = entry.version.versionLabel { Text(label).font(.cFootnote).foregroundStyle(.secondary) }
                }
                if let summary = entry.policy.summary?.nonEmpty { Text(summary).font(.cCallout) }
            }
            if let text = entry.version.bodyMarkdown?.nonEmpty {
                Section { Text(Format.markdown(text)).font(.cCallout).textSelection(.enabled) }
            }
            if entry.accepted {
                Section {
                    Label("Accepted\(entry.acceptance?.acceptedAt.map { " \($0.formatted(date: .abbreviated, time: .omitted))" } ?? "")", systemImage: "checkmark.seal.fill")
                        .foregroundStyle(.green)
                }
            } else {
                acceptSection
            }
        }
        .clusterScreen()
        .navigationTitle("Policy")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var acceptSection: some View {
        switch entry.version.acceptanceMode {
        case "acknowledge":
            Section {
                Button(busy ? "Saving…" : "I've read this") { Task { await accept(["mode": "acknowledge"]) } }.disabled(busy)
            } footer: { footer }
        case "initials":
            Section {
                TextField("Your initials", text: $initials).textInputAutocapitalization(.characters)
                Button(busy ? "Saving…" : "Accept") { Task { await accept(["mode": "initials", "initials": initials]) } }
                    .disabled(busy || initials.nonEmpty == nil)
            } footer: { footer }
        case "signature":
            Section {
                TextField("Type your full name", text: $signature).textContentType(.name)
                Button(busy ? "Saving…" : "Sign") { Task { await accept(["mode": "signature", "signature": signature]) } }
                    .disabled(busy || signature.nonEmpty == nil)
            } footer: { footer }
        case "form":
            PolicyFormSection(versionId: entry.version.id, busy: busy, error: error) { submissionId in
                await accept(["mode": "form", "formSubmissionId": submissionId])
            }
        default:
            EmptyView()
        }
    }

    private var footer: some View {
        Group {
            if let error { Text(error).foregroundStyle(.red) } else { Text("Your acceptance is saved to your records.") }
        }
    }

    private func accept(_ body: [String: Any]) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.client.call("POST", "/api/studio-policies/\(entry.version.id)/accept", body)
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// A policy accepted by filling in a form: the form first, then acceptance with that response.
private struct PolicyFormSection: View {
    @Environment(AppModel.self) private var model
    let versionId: String
    let busy: Bool
    let error: String?
    let accept: (String) async -> Void

    private struct Required: Decodable {
        struct Entry: Decodable {
            struct Version: Decodable { let id: String }
            struct Document: Decodable { struct Form: Decodable { let key: String; let title: String? }; let form: Form }
            let version: Version
            let formDocument: Document?
            let existingFormSubmissionId: String?
        }
        let policies: [Entry]
    }

    @State private var entry: Required.Entry?
    @State private var loaded = false

    var body: some View {
        Section {
            if let existing = entry?.existingFormSubmissionId {
                Button(busy ? "Saving…" : "Accept with your completed form") { Task { await accept(existing) } }.disabled(busy)
            } else if let form = entry?.formDocument?.form {
                NavigationLink {
                    FormRunnerView(key: form.key) { submissionId in await accept(submissionId) }
                } label: {
                    Label("Fill in \(form.title ?? "the policy form")", systemImage: "list.bullet.clipboard")
                }
            } else if loaded {
                Text("The form for this policy isn't available. Ask a studio admin.").font(.cFootnote).foregroundStyle(.secondary)
            } else {
                ProgressView()
            }
        } footer: {
            if let error { Text(error).foregroundStyle(.red) } else { Text("This policy is accepted by filling in a form. Sending the form accepts the policy.") }
        }
        .task {
            entry = try? await model.client.get("/api/studio-policies/required", as: Required.self).policies.first { $0.version.id == versionId }
            loaded = true
        }
    }
}

// MARK: Onboarding

private struct OnboardingFeed: Decodable {
    struct Plan: Decodable, Identifiable {
        struct Lifecycle: Decodable { let dueAt: Date?; let overdue: Bool? }
        struct Info: Decodable { let title: String; let description: String? }
        struct Progress: Decodable { let complete: Int; let total: Int; let requiredComplete: Int; let requiredTotal: Int; let done: Bool }
        struct Step: Decodable, Identifiable {
            struct Action: Decodable {
                struct FormDocument: Decodable { struct Form: Decodable { let key: String }; let form: Form }
                let kind: String
                let packetId: String?
                let reason: String?
                let policy: PolicyEntry.Policy?
                let version: PolicyEntry.Version?
                let document: FormDocument?
            }
            let id: String
            let kind: String
            let resourceLabel: String
            let resourceVersionLabel: String?
            let required: Bool
            let complete: Bool
            let completedAt: Date?
            let action: Action?
        }
        let assignmentId: String
        let lifecycle: Lifecycle
        let plan: Info
        let progress: Progress
        let steps: [Step]
        var id: String { assignmentId }
    }
    let plans: [Plan]?
}

/// One onboarding plan: each step and the way to finish it here.
struct OnboardingView: View {
    @Environment(AppModel.self) private var model
    let assignmentId: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/onboarding", as: OnboardingFeed.self).plans ?? [] }) { plans, reload in
            if let plan = plans.first(where: { $0.assignmentId == assignmentId }) {
                List {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(plan.plan.title).font(.cTitle)
                            if let details = plan.plan.description?.nonEmpty { Text(details).font(.cFootnote).foregroundStyle(.secondary) }
                            ProgressView(value: Double(plan.progress.requiredComplete), total: Double(max(plan.progress.requiredTotal, 1))).tint(.clusterAccent)
                            Text("\(plan.progress.requiredComplete) of \(plan.progress.requiredTotal) required steps done")
                                .font(.cCaption).foregroundStyle(.secondary)
                            if let due = plan.lifecycle.dueAt {
                                Label("Due \(Format.due(due))", systemImage: "calendar").font(.cCaption)
                                    .foregroundStyle(plan.lifecycle.overdue == true ? Color.red : Color.secondary)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    Section("Steps") {
                        ForEach(plan.steps) { step in stepRow(step, reload: reload) }
                    }
                }
            } else {
                ContentUnavailableView("Onboarding finished", systemImage: "checkmark.circle", description: Text("This plan isn't assigned to you any more."))
            }
        }
        .navigationTitle("Onboarding")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func stepRow(_ step: OnboardingFeed.Plan.Step, reload: @escaping () async -> Void) -> some View {
        let label = HStack(spacing: 12) {
            Image(systemName: step.complete ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(step.complete ? Color.clusterAccent : Color.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(step.resourceLabel).font(.cBody).strikethrough(step.complete)
                Text([step.kind.capitalized, step.resourceVersionLabel, step.required ? nil : "Optional"].compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption).foregroundStyle(.secondary)
                if !step.complete, let reason = step.action?.reason, step.action?.kind == "unavailable" {
                    Text(reason).font(.cCaption).foregroundStyle(.orange)
                }
            }
        }
        if step.complete {
            label
        } else if let action = step.action, action.kind == "packet", let packet = action.packetId {
            NavigationLink(value: Route.packet(id: packet, title: step.resourceLabel)) { label }
        } else if let action = step.action, action.kind == "form", let key = action.document?.form.key {
            NavigationLink(value: Route.form(key: key)) { label }
        } else if let action = step.action, action.kind == "policy", let policy = action.policy, let version = action.version {
            NavigationLink {
                PolicyDetail(entry: PolicyEntry(policy: policy, version: version, accepted: false, acceptance: nil), reload: reload)
            } label: { label }
        } else {
            label
        }
    }
}

// MARK: Records

struct PersonnelRecord: Decodable, Identifiable {
    struct Action: Decodable, Identifiable {
        let id: String
        let userId: String
        let actionType: String
        let status: String
        let dueAt: Date?
        let completedAt: Date?
        var label: String { actionType.replacingOccurrences(of: "_", with: " ").capitalized }
    }
    struct Attachment: Decodable, Identifiable {
        struct Item: Decodable { let title: String?; let originalName: String?; let mimeType: String? }
        let id: String
        let item: Item?
        let fileUrl: String
    }
    let id: String
    let title: String
    let recordType: String?
    let status: String?
    let classification: String?
    let effectiveAt: Date?
    let accessReasonRequired: Bool?
    let actions: [Action]?
    let attachments: [Attachment]?
}

private struct RecordList: Decodable { let records: [PersonnelRecord] }
private struct RecordEnvelope: Decodable { let record: PersonnelRecord }

/// Your personnel records: what's on file and anything you're asked to do.
struct MyRecordsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader(load: { try await model.client.get("/api/my-records", as: RecordList.self).records }) { records, _ in
            List {
                if records.isEmpty { EmptyNote(text: "No records") }
                ForEach(records) { record in
                    NavigationLink(value: Route.record(id: record.id)) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(record.classification == "restricted" ? "Restricted record" : record.title).font(.cBody)
                                Spacer()
                                let open = (record.actions ?? []).filter { $0.userId == model.user?.id && $0.status != "completed" }.count
                                if open > 0 { Pill(text: open == 1 ? "1 to do" : "\(open) to do", color: .orange) }
                            }
                            Text([record.recordType?.replacingOccurrences(of: "_", with: " ").capitalized,
                                  record.effectiveAt.map { $0.formatted(date: .abbreviated, time: .omitted) }].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("My records")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// One record. Sensitive records need a fresh identity check on the web first.
struct RecordDetailView: View {
    @Environment(AppModel.self) private var model
    let recordId: String
    @State private var completing: PersonnelRecord.Action?
    @State private var error: String?

    var body: some View {
        Loader(load: load) { record, reload in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(record.title).font(.cTitle)
                        Text([record.recordType?.replacingOccurrences(of: "_", with: " ").capitalized, record.classification?.capitalized]
                            .compactMap { $0 }.joined(separator: " · ")).font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    if let effective = record.effectiveAt { LabeledContent("Effective", value: effective.formatted(date: .abbreviated, time: .omitted)) }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                let mine = (record.actions ?? []).filter { $0.userId == model.user?.id }
                if !mine.isEmpty {
                    Section("For you") {
                        ForEach(mine) { action in
                            if action.status == "completed" {
                                Label("\(action.label) done", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                            } else {
                                Button { completing = action } label: {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(action.label).font(.cBody)
                                        if let due = action.dueAt { Text("Due \(Format.due(due))").font(.cCaption).foregroundStyle(due < .now ? Color.red : Color.secondary) }
                                    }
                                }
                            }
                        }
                    }
                }
                let files = record.attachments ?? []
                if !files.isEmpty, let base = model.api?.baseURL {
                    Section("Files") {
                        ForEach(files) { file in
                            Link(destination: URL(string: file.fileUrl, relativeTo: base)?.absoluteURL ?? base) {
                                Label(file.item?.title ?? file.item?.originalName ?? "File", systemImage: "doc")
                            }
                        }
                    }
                }
            }
            .confirmationDialog("\(completing?.label ?? "Complete") this record?", isPresented: Binding(get: { completing != nil }, set: { if !$0 { completing = nil } }), titleVisibility: .visible) {
                Button("Complete") { if let action = completing { Task { await complete(record, action, reload) } } }
            } message: {
                Text("Your completion is saved on the record.")
            }
        }
        .navigationTitle("Record")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> PersonnelRecord {
        do {
            return try await model.client.get("/api/personnel-records/\(recordId)", as: RecordEnvelope.self).record
        } catch let failure as APIError where ["SECURITY_VERIFICATION_REQUIRED", "PERSONNEL_RECORD_REASON_REQUIRED"].contains(failure.code ?? "") {
            throw APIError(status: failure.status, code: failure.code, message: "This record needs a fresh identity check. Open it in Cluster on the web.")
        }
    }

    private func complete(_ record: PersonnelRecord, _ action: PersonnelRecord.Action, _ reload: () async -> Void) async {
        error = nil
        do {
            try await model.client.call("POST", "/api/personnel-records/\(record.id)/actions/\(action.id)/complete", ["evidence": ["completedFrom": "ios_my_records"]])
            await reload()
        } catch let failure as APIError where ["SECURITY_VERIFICATION_REQUIRED", "PERSONNEL_RECORD_REASON_REQUIRED"].contains(failure.code ?? "") {
            error = "This record needs a fresh identity check. Complete it in Cluster on the web."
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Downloads

private struct DownloadsInfo: Decodable {
    struct Desktop: Decodable { let version: String; let installerUrl: String; let portableUrl: String; let releaseUrl: String }
    struct IOS: Decodable { let testflightUrl: String? }
    let serverVersion: String?
    let desktop: Desktop?
    let ios: IOS?
}

/// Cluster's other apps: the Windows desktop app and the iPhone beta.
struct DownloadsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader(load: { try await model.client.get("/api/downloads", as: DownloadsInfo.self) }) { info, _ in
            List {
                Section {
                    if let server = info.serverVersion { LabeledContent("Server", value: server) }
                    LabeledContent("This app", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                }
                if let desktop = info.desktop {
                    Section {
                        if let url = URL(string: desktop.installerUrl) { Link(destination: url) { Label("Windows installer", systemImage: "arrow.down.circle") } }
                        if let url = URL(string: desktop.portableUrl) { Link(destination: url) { Label("Windows portable (zip)", systemImage: "archivebox") } }
                        if let url = URL(string: desktop.releaseUrl) { Link(destination: url) { Label("Release notes", systemImage: "doc.text") } }
                    } header: {
                        Text("Cluster for Windows \(desktop.version)")
                    } footer: {
                        Text("Send the link to your computer to install it there.")
                    }
                }
                if let link = info.ios?.testflightUrl, let url = URL(string: link) {
                    Section("iPhone beta") {
                        Link(destination: url) { Label("Join on TestFlight", systemImage: "airplane") }
                        ShareLink(item: url) { Label("Share TestFlight link", systemImage: "square.and.arrow.up") }
                    }
                }
            }
        }
        .navigationTitle("Downloads")
        .navigationBarTitleDisplayMode(.inline)
    }
}
