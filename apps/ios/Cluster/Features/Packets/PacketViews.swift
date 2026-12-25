import QuickLook
import SwiftUI

/// Packets shared with you. Ones waiting on you come first.
struct PacketsView: View {
    @Environment(AppModel.self) private var model
    @State private var creating = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/packets", as: PacketList.self).packets }) { packets, reload in
            let waiting = packets.filter(\.needsAction)
            let rest = packets.filter { !$0.needsAction }
            List {
                if packets.isEmpty { EmptyNote(text: "No packets shared with you") }
                if !waiting.isEmpty {
                    Section("To complete") { ForEach(waiting) { PacketRow(packet: $0) } }
                }
                if !rest.isEmpty {
                    Section(waiting.isEmpty ? "" : "All packets") { ForEach(rest) { PacketRow(packet: $0) } }
                }
            }
            .toolbar {
                if model.user?.isAdmin == true || packets.contains(where: { $0.canAuthor == true }) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { creating = true } label: { Image(systemName: "plus") }.accessibilityLabel("New packet")
                    }
                }
            }
            .sheet(isPresented: $creating) { PacketEditor(packet: nil) { _ in await reload() } }
        }
        .navigationTitle("Packets")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct PacketRow: View {
    let packet: Packet

    var body: some View {
        NavigationLink(value: Route.packet(id: packet.id, title: packet.title)) {
            HStack(spacing: 12) {
                Image(systemName: "shippingbox.fill")
                    .foregroundStyle(Color(hex: packet.metadata?.folderColor) ?? .clusterAccent)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(packet.title).font(.cBody).lineLimit(2)
                    Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                if packet.isComplete {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Complete")
                } else if packet.packetDefinition?.required == true && packet.needsAction {
                    Pill(text: "Required", color: .orange)
                }
            }
        }
    }

    private var detail: String {
        var parts = [packet.packetDefinition?.versionLabel.map { "Version \($0)" }].compactMap { $0 }
        switch (packet.mode, packet.completionState ?? "") {
        case (_, "complete"): parts.append(packet.completion?.completedAt.map { "Done \(Format.relative($0))" } ?? "Done")
        case (_, "expired"): parts.append("Needs renewing")
        case ("read", _): parts.append("Read it")
        case ("acknowledge", _): parts.append("Acknowledge it")
        case ("form", _): parts.append("Fill in a form")
        default: break
        }
        return parts.joined(separator: " · ")
    }
}

/// One packet: its published contents, downloads and the step that completes it.
struct PacketView: View {
    @Environment(AppModel.self) private var model
    let packetId: String
    let title: String

    @State private var releaseId: String?
    @State private var preview: URL?
    @State private var opening: String?
    @State private var error: String?
    @State private var confirming: Confirm?

    private enum Confirm: Identifiable { case acknowledgeRelease, complete(String); var id: String { "\(self)" } }

    private struct Loaded {
        let packet: Packet?
        let releases: [PacketRelease]
        let catalog: PacketCatalog?
        let acknowledged: Date?
    }

    var body: some View {
        Loader(load: load) { loaded, reload in
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                header(loaded)
                if let packet = loaded.packet, packet.needsAction || packet.isComplete, packet.mode != "none" {
                    completion(packet, reload: reload)
                }
                if let catalog = loaded.catalog {
                    if let requirement = loaded.releases.first(where: { $0.releaseId == catalog.releaseId })?.requiredAcknowledgment {
                        acknowledgement(requirement, acknowledged: loaded.acknowledged)
                    }
                    Section {
                        if catalog.contents.isEmpty { EmptyNote(text: "This version is empty") }
                        ForEach(catalog.contents) { entry in
                            Button { open(entry, catalog: catalog) } label: { EntryRow(entry: entry, busy: opening == "\(entry.position)") }
                                .buttonStyle(.plain)
                                .disabled(!entry.downloadable || opening != nil)
                        }
                    } header: {
                        Text("Contents")
                    } footer: {
                        if catalog.contents.contains(where: { !$0.downloadable }) {
                            Text("Some items are still being prepared for download.")
                        }
                    }
                } else {
                    EmptyNote(text: "Nothing has been published yet")
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { PacketAuthorMenu(packetId: packetId) { await reload() } }
                if let catalog = loaded.catalog, catalog.contents.contains(where: \.downloadable) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { downloadAll(catalog) } label: { Image(systemName: opening == "all" ? "ellipsis" : "square.and.arrow.down") }
                            .disabled(opening != nil)
                            .accessibilityLabel("Download all")
                    }
                }
            }
            .confirmationDialog(confirmTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }), titleVisibility: .visible, presenting: confirming) { action in
                switch action {
                case .acknowledgeRelease:
                    Button("I've reviewed it") { Task { await acknowledgeRelease(loaded.catalog, reload: reload) } }
                case let .complete(step):
                    Button(step == "read" ? "Mark as read" : "Acknowledge") { Task { await complete(step, formSubmission: nil, reload: reload) } }
                }
            } message: { _ in
                Text("This records that you reviewed version \(loaded.catalog?.versionLabel ?? loaded.packet?.packetDefinition?.versionLabel ?? "").")
            }
        }
        // Choosing another version reloads its contents.
        .id(releaseId ?? "latest")
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($preview)
    }

    private var confirmTitle: String {
        if case .complete("read") = confirming { return "Mark this packet as read?" }
        return "Acknowledge this packet?"
    }

    @ViewBuilder
    private func header(_ loaded: Loaded) -> some View {
        Section {
            if let text = loaded.packet?.description?.nonEmpty { Text(text).font(.cFootnote).foregroundStyle(.secondary) }
            if loaded.releases.count > 1 {
                Picker("Version", selection: Binding(get: { releaseId ?? loaded.catalog?.releaseId ?? "" }, set: { releaseId = $0 })) {
                    ForEach(loaded.releases) { release in
                        Text(release.versionLabel + (release.releaseId == loaded.releases.first?.releaseId ? " (latest)" : "")).tag(release.releaseId)
                    }
                }
            } else if let catalog = loaded.catalog {
                LabeledContent("Version", value: catalog.versionLabel)
            }
            if let published = loaded.releases.first(where: { $0.releaseId == loaded.catalog?.releaseId })?.publishedAt {
                LabeledContent("Published", value: published.formatted(date: .abbreviated, time: .omitted))
            }
        }
    }

    @ViewBuilder
    private func completion(_ packet: Packet, reload: @escaping () async -> Void) -> some View {
        Section {
            if packet.isComplete {
                Label(packet.completion?.completedAt.map { "Completed \($0.formatted(date: .abbreviated, time: .omitted))" } ?? "Completed", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
                if let until = packet.completion?.validUntil {
                    LabeledContent("Renew by", value: until.formatted(date: .abbreviated, time: .omitted))
                }
            } else {
                switch packet.mode {
                case "read":
                    Button { confirming = .complete("read") } label: { Label("Mark as read", systemImage: "eye") }
                case "acknowledge":
                    Button { confirming = .complete("acknowledge") } label: { Label("Acknowledge", systemImage: "checkmark.seal") }
                case "form":
                    if let submission = packet.completionFormSubmissionId {
                        Button { Task { await complete("form", formSubmission: submission, reload: reload) } } label: {
                            Label("Complete with your form response", systemImage: "checkmark.seal")
                        }
                    } else if let form = packet.completionForm {
                        NavigationLink(value: Route.form(key: form.key)) { Label("Fill in \(form.title)", systemImage: "doc.text") }
                    } else {
                        Text("This packet's form isn't available.").font(.cFootnote).foregroundStyle(.secondary)
                    }
                default: EmptyView()
                }
            }
        } footer: {
            if !packet.isComplete, packet.packetDefinition?.required == true { Text("Required by your studio.") }
        }
    }

    @ViewBuilder
    private func acknowledgement(_ requirement: PacketRelease.Requirement, acknowledged: Date?) -> some View {
        Section {
            if let at = acknowledged ?? requirement.acknowledgedAt {
                Label("Reviewed \(at.formatted(date: .abbreviated, time: .omitted))", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
            } else {
                Button { confirming = .acknowledgeRelease } label: { Label("Confirm you've reviewed this version", systemImage: "checkmark.seal") }
            }
        } footer: {
            if acknowledged == nil, requirement.acknowledgedAt == nil, let due = requirement.dueAt { Text("Due \(Format.due(due))") }
        }
    }

    private var base: String { "/api/packets/\(packetId)" }

    private func load() async throws -> Loaded {
        async let list = model.client.get("/api/packets", as: PacketList.self)
        async let deliveries = model.client.get(base + "/deliveries", as: PacketReleases.self)
        let (packets, releases) = try await (list.packets, deliveries.releases)
        let chosen = releases.first { $0.releaseId == releaseId } ?? releases.first
        var catalog: PacketCatalog?
        var acknowledged: Date?
        if let chosen {
            async let fetched = model.client.get(base + "/deliveries/\(chosen.releaseId)/catalog", as: PacketCatalogResponse.self)
            async let record = try? model.client.get(base + "/deliveries/\(chosen.releaseId)/acknowledgment", as: PacketAcknowledgment.self)
            catalog = try await fetched.catalog
            acknowledged = await record?.acknowledgment?.acknowledgedAt
        }
        return Loaded(packet: packets.first { $0.id == packetId }, releases: releases, catalog: catalog, acknowledged: acknowledged)
    }

    private func open(_ entry: PacketCatalog.Entry, catalog: PacketCatalog) {
        error = nil
        opening = "\(entry.position)"
        Task {
            let name = entry.title.replacingOccurrences(of: "/", with: "-") + (entry.format.map { ".\($0)" } ?? "")
            do { preview = try await model.client.download(base + "/deliveries/\(catalog.releaseId)/artifacts/\(entry.position)", fileName: name) }
            catch { self.error = error.localizedDescription }
            opening = nil
        }
    }

    private func downloadAll(_ catalog: PacketCatalog) {
        error = nil
        opening = "all"
        Task {
            let name = "\(title) \(catalog.versionLabel).zip".replacingOccurrences(of: "/", with: "-")
            do { preview = try await model.client.download(base + "/deliveries/\(catalog.releaseId)/bundle", fileName: name) }
            catch { self.error = error.localizedDescription }
            opening = nil
        }
    }

    private func acknowledgeRelease(_ catalog: PacketCatalog?, reload: () async -> Void) async {
        guard let catalog else { return }
        do {
            try await model.client.call("POST", base + "/deliveries/\(catalog.releaseId)/acknowledge",
                                        ["expectedManifestSha256": catalog.manifestSha256, "expectedVersionLabel": catalog.versionLabel, "confirmed": true])
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }

    private func complete(_ action: String, formSubmission: String?, reload: () async -> Void) async {
        var body: [String: Any] = ["action": action]
        if let formSubmission { body["formSubmissionId"] = formSubmission }
        do {
            try await model.client.call("POST", base + "/complete", body)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }
}

private struct EntryRow: View {
    let entry: PacketCatalog.Entry
    var busy = false

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(Color.clusterAccent).frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.title).font(.cBody).lineLimit(2)
                Text(detail).font(.cCaption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if busy { ProgressView() }
            else if entry.downloadable { Image(systemName: "arrow.down.circle").foregroundStyle(.secondary) }
        }
        .contentShape(Rectangle())
        .opacity(entry.downloadable ? 1 : 0.5)
    }

    private var icon: String {
        switch entry.format ?? entry.kind {
        case "pdf": "doc.richtext"
        case "png", "jpg", "jpeg", "webp", "image": "photo"
        case "mp4", "mov", "video": "film"
        case "wav", "mp3", "audio": "waveform"
        case "note", "txt", "md": "doc.text"
        default: "doc"
        }
    }

    private var detail: String {
        [entry.format?.uppercased(), entry.sizeBytes.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) },
         entry.downloadable ? nil : "Preparing"].compactMap { $0 }.joined(separator: " · ")
    }
}
