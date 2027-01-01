import QuickLook
import SwiftUI

/// Player and client tickets: up for grabs, mine, my teams' and all, like the web's Tickets inbox.
struct TicketsView: View {
    @Environment(AppModel.self) private var model
    @State private var view = "open"
    @State private var done = false

    var body: some View {
        Loader(key: "\(view)-\(done)", load: load) { tickets, reload in
            List {
                Section {
                    Picker("Show", selection: $view) {
                        Text("Free").tag("open")
                        Text("Mine").tag("mine")
                        Text("Teams").tag("teams")
                        if model.ticketsHeld > 0 || view == "held" { Text("To show").tag("held") }
                        Text("All").tag("all")
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                if tickets.isEmpty { EmptyNote(text: done ? "Nothing finished here yet" : "Nothing waiting here") }
                ForEach(tickets) { ticket in
                    RouteLink(value: Route.ticket(id: ticket.id)) { TicketRowView(ticket: ticket) }
                }
            }
            .onChange(of: model.ticketsChanged) { Task { await reload() } }
        }
        .navigationTitle("Tickets")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Picker("Status", selection: $done) {
                        Text("Active").tag(false)
                        Text("Done").tag(true)
                    }
                } label: {
                    Image(systemName: done ? "checkmark.circle.fill" : "line.3.horizontal.decrease.circle")
                }
                .accessibilityLabel(done ? "Showing done tickets" : "Showing active tickets")
            }
        }
    }

    private func load() async throws -> [TicketRow] {
        try await model.client.get("/api/studio/tickets?view=\(view)&status=\(done ? "done" : "active")", as: TicketList.self).tickets
    }
}

enum TicketKind {
    static func label(_ kind: String) -> String {
        switch kind {
        case "bug": "Bug"
        case "idea": "Idea"
        case "support": "Support"
        case "contact": "Contact"
        case "application": "Application"
        default: "Request"
        }
    }
    static func color(_ kind: String) -> Color {
        switch kind {
        case "bug": .red
        case "idea": .purple
        case "support": .clusterAccent
        case "contact": .teal
        case "application": .orange
        default: .secondary
        }
    }
}

private struct TicketRowView: View {
    let ticket: TicketRow

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(ticket.awaitingStudio && ticket.active ? Color.clusterAccent : Color.clear)
                .frame(width: 8, height: 8)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Pill(text: ticket.code, color: TicketKind.color(ticket.kind))
                    Text(ticket.title).font(.cHeadline).lineLimit(2)
                    Spacer(minLength: 6)
                    Text(Format.relative(ticket.lastActivityAt)).font(.cCaption).foregroundStyle(.secondary).fixedSize()
                }
                if let preview = ticket.preview?.nonEmpty {
                    Text(preview).font(.cFootnote).foregroundStyle(.secondary).lineLimit(2)
                }
                let votes = (ticket.votes ?? 0) > 1 ? "\(ticket.votes ?? 0) votes" : nil
                let context = [TicketKind.label(ticket.kind), ticket.statusLabel, ticket.assignee?.name, ticket.project?.name, ticket.contactName, votes].compactMap { $0?.nonEmpty }
                Text(context.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 2)
    }
}

private struct VideoLink: Identifiable { let id: String }

struct TicketDetailView: View {
    @Environment(AppModel.self) private var model
    let ticketId: String
    @State private var error: String?
    @State private var preview: URL?
    @State private var video: VideoLink?
    @State private var addingCard = false
    @State private var handingOn = false
    @State private var note = false
    @State private var ask: Ask?
    @State private var typed = ""
    @State private var publishing = false
    @State private var about = false
    @State private var confirm: Confirm?
    @State private var copied: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeDetail) private var closeDetail

    /// One line to type.
    private enum Ask: String, Identifiable {
        case merge, fixed, rename
        var id: String { rawValue }
        var title: String { self == .merge ? "Duplicate of which ticket?" : self == .fixed ? "Fixed in which version?" : "Rename" }
        var message: String { self == .merge ? "Its votes move over, and players are sent there." : self == .fixed ? "Players see it on the ticket." : "Only the studio sees this title." }
        var prompt: String { self == .merge ? "#0142" : self == .fixed ? "Version" : "Title" }
        var action: String { self == .merge ? "Merge" : "Save" }
    }
    private enum Confirm: Identifiable, Equatable {
        case email, sender, newLink, kind(String), delete
        var id: String { "\(self)" }
    }

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio/tickets/\(ticketId)", as: TicketDetail.self) }) { ticket, reload in
            extras(ticket, reload) {
            // The ticket's details scroll away with the thread, so the replies get the
            // screen once the keyboard is up.
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    header(ticket, reload: reload)
                    Divider()
                    thread(ticket)
                }
                .padding()
            }
                .defaultScrollAnchor(.bottom)
                .scrollDismissesKeyboard(.interactively)
                .safeAreaInset(edge: .bottom) { composer(ticket, reload) }
                .onChange(of: model.ticketsChanged) { Task { await reload() } }
                .sheet(isPresented: $addingCard) {
                    ProjectPicker(title: "Add to a project board") { project in
                        struct Made: Decodable { let cardId: String }
                        _ = try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/card", ["projectId": project.id], as: Made.self)
                        await reload()
                    }
                }
                .sheet(isPresented: $handingOn) { HandOnView { place in update(place, reload) } }
            }
        }
        .errorNotice($error)
        .navigationTitle("Ticket")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { link in StreamingVideo(path: link.id) }
    }

    /// What the More menu opens.
    private func extras(_ ticket: TicketDetail, _ reload: @escaping () async -> Void, @ViewBuilder content: () -> some View) -> some View {
        content()
            .sheet(isPresented: $publishing) { PublicTextView(ticket: ticket) { body in update(body, reload) } }
            .sheet(isPresented: $about) { TicketAboutView(ticket: ticket) }
            .alert(ask?.title ?? "", isPresented: Binding(get: { ask != nil }, set: { if !$0 { ask = nil } }), presenting: ask) { what in
                TextField(what.prompt, text: $typed)
                Button(what.action) { answer(what, reload) }
                Button("Cancel", role: .cancel) {}
            } message: { Text($0.message) }
            .confirmationDialog(question(ticket), isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), titleVisibility: .visible, presenting: confirm) { what in
                Button(what == .delete ? "Delete" : what == .newLink ? "New link" : what == .email || what == .sender ? "Block" : "Change", role: what == .delete ? .destructive : nil) { run(what, ticket, reload) }
            }
            .overlay(alignment: .top) {
                if let copied { Label(copied, systemImage: "doc.on.doc").font(.cFootnote).padding(.horizontal, 14).padding(.vertical, 9).clusterGlass(in: Capsule()).padding(.top, 8).transition(.opacity) }
            }
    }

    private func question(_ ticket: TicketDetail) -> String {
        switch confirm {
        case .email: "Block \(ticket.contactEmail ?? "this email")? Nothing they send comes in anymore."
        case .sender: "Block this connection? Nothing sent from it comes in anymore."
        case .newLink: "Make a new link? The old link and key stop working right away."
        case .kind(let kind): "Make it \(TicketKind.label(kind).lowercased())? It keeps its number." + (ticket.listed && !["bug", "idea"].contains(kind) ? " It leaves the public list." : "")
        case .delete: "Delete \(ticket.code)? Everything said and sent in it goes for good."
        case nil: ""
        }
    }

    private func answer(_ what: Ask, _ reload: @escaping () async -> Void) {
        switch what {
        case .rename: if let title = typed.nonEmpty { update(["title": title], reload) }
        case .fixed: update(["status": "fixed", "fixedIn": typed.nonEmpty ?? NSNull() as Any], reload)
        case .merge:
            // "#0142", "142" and "#0142-K7QF2P" all name the same ticket.
            guard let number = typed.split(separator: "-").first.flatMap({ Int($0.filter(\.isNumber)) }), number > 0 else { error = "Type the number, like #0142."; return }
            act(reload) { try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/merge", ["number": number]) }
        }
    }

    private func run(_ what: Confirm, _ ticket: TicketDetail, _ reload: @escaping () async -> Void) {
        switch what {
        case .email, .sender: act(reload) { try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/block", ["kind": what == .email ? "email" : "sender"]) }
        case .kind(let kind): update(["kind": kind], reload)
        case .newLink: copyLink(ticket, renew: true, reload)
        case .delete:
            Task {
                do { try await model.client.call("DELETE", "/api/studio/tickets/\(ticketId)"); await model.refreshBadges(); dismiss(); closeDetail() }
                catch { self.error = error.localizedDescription }
            }
        }
    }

    private func copyLink(_ ticket: TicketDetail, renew: Bool, _ reload: @escaping () async -> Void) {
        struct Link: Decodable { let key: String?; let link: String? }
        act(reload) {
            let value = try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/link", ["renew": renew], as: Link.self)
            UIPasteboard.general.string = value.link?.nonEmpty ?? "\(ticket.code)-\(value.key ?? "")"
            withAnimation { copied = value.link?.nonEmpty == nil ? "Number and key copied" : "Link copied" }
            Task { try? await Task.sleep(for: .seconds(2)); withAnimation { copied = nil } }
        }
    }

    private func act(_ reload: @escaping () async -> Void, _ work: @escaping () async throws -> Void) {
        Task {
            do { try await work(); error = nil } catch { self.error = error.localizedDescription }
            await reload()
            await model.refreshBadges()
        }
    }

    private func ask(_ what: Ask, _ text: String) { typed = text; ask = what }

    @ViewBuilder private func moreMenu(_ ticket: TicketDetail, _ reload: @escaping () async -> Void) -> some View {
        Button("Details", systemImage: "info.circle") { about = true }
        Section {
            Button("Hand it on", systemImage: "arrowshape.turn.up.right") { handingOn = true }
            if ticket.card == nil { Button("Add to a board", systemImage: "plus.rectangle.on.rectangle") { addingCard = true } }
            Button("Rename", systemImage: "pencil") { ask(.rename, ticket.title) }
            if ticket.submissionId == nil {
                Menu("Change type", systemImage: "arrow.triangle.2.circlepath") {
                    ForEach(["bug", "idea", "support", "contact", "request"].filter { $0 != ticket.kind }, id: \.self) { kind in Button(TicketKind.label(kind)) { confirm = .kind(kind) } }
                }
            }
            if ticket.listed { Button("Merge into another", systemImage: "arrow.triangle.merge") { ask(.merge, "") } }
        }
        if ticket.listed {
            Section {
                Button(ticket.visibility == "public" ? "Edit what players see" : "Show to players", systemImage: "globe") { publishing = true }
                if ticket.visibility == "public" { Button("Hide from players", systemImage: "eye.slash") { update(["visibility": "private"], reload) } }
            }
        }
        if ticket.audience != "client" {
            Section {
                Button("Copy their link", systemImage: "link") { copyLink(ticket, renew: false, reload) }
                Button("Make a new link", systemImage: "arrow.clockwise") { confirm = .newLink }
            }
        }
        Section {
            if ticket.contactEmail?.nonEmpty != nil { Button("Block this email", systemImage: "hand.raised") { confirm = .email } }
            if ticket.hasSender == true { Button("Block this connection", systemImage: "hand.raised") { confirm = .sender } }
            if model.user?.isAdmin == true && ticket.submissionId == nil { Button("Delete", systemImage: "trash", role: .destructive) { confirm = .delete } }
        }
    }

    private func thread(_ ticket: TicketDetail) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(ticket.messages) { message in
                VStack(alignment: .leading, spacing: 6) {
                    TicketBubble(author: message.author ?? ticket.contactName ?? "Them", text: message.body, date: message.createdAt, fromStudio: message.fromStudio, note: message.note == true)
                    if let files = message.attachments, !files.isEmpty {
                        MediaStrip(attachments: files, alignment: message.fromStudio ? .trailing : .leading) { open($0) }
                    }
                    ForEach(message.files ?? []) { Text($0.line).font(.cCaption).foregroundStyle(.secondary) }
                }
            }
        }
    }

    private func composer(_ ticket: TicketDetail, _ reload: @escaping () async -> Void) -> some View {
        VStack(spacing: 0) {
            Picker("Who sees it", selection: $note) {
                Text("Reply").tag(false)
                Text("Studio note").tag(true)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .accessibilityHint("A studio note is only seen by the studio")
            Composer(placeholder: note ? "Note" : "Reply", repliesFor: note ? nil : ticket.conversationId) { text in
                try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/messages", ["body": text, "note": note])
                await reload()
            }
        }
    }

    @ViewBuilder
    private func header(_ ticket: TicketDetail, reload: @escaping () async -> Void) -> some View {
        let mine = ticket.assigneeUserId != nil && ticket.assigneeUserId == model.user?.id
        VStack(alignment: .leading, spacing: 8) {
            Text(ticket.title).font(.cTitle)
            Text([ticket.code, TicketKind.label(ticket.kind), ticket.project?.name, ticket.version, ticket.platform, ticket.contactName, ticket.contactEmail]
                .compactMap { $0?.nonEmpty }.joined(separator: " · "))
                .font(.cCaption)
                .foregroundStyle(.secondary)
            if ticket.visibility == "held" { held(ticket, reload: reload) }
            HStack(spacing: 8) {
                Menu {
                    Picker("Status", selection: Binding(get: { ticket.status }, set: { value in
                        if value == "duplicate" { ask(.merge, "") } else if value == "fixed" { ask(.fixed, ticket.fixedIn ?? "") } else { update(["status": value], reload) }
                    })) {
                        ForEach(ticket.statuses ?? []) { Text($0.label).tag($0.id) }
                    }
                } label: { MenuChip(text: ticket.statusLabel ?? ticket.status) }
                .accessibilityLabel("Status, \(ticket.statusLabel ?? ticket.status)")
                Menu {
                    Picker("Priority", selection: Binding(get: { ticket.priority ?? "normal" }, set: { value in update(["priority": value], reload) })) {
                        ForEach(TicketPriority.allCases) { Text($0.label).tag($0.rawValue) }
                    }
                } label: { MenuChip(text: TicketPriority(rawValue: ticket.priority ?? "normal")?.label ?? "Normal", color: Priority.color(ticket.priority == "normal" ? nil : ticket.priority)) }
                .accessibilityLabel("Priority")
                Button(mine ? "Let go" : ticket.assigneeUserId == nil ? "Claim" : "Take over") {
                    update(["assigneeUserId": mine ? NSNull() : (model.user?.id ?? "") as Any], reload)
                }
                .font(.cFootnote.weight(.semibold))
                .glassButton()
                .controlSize(.small)
                Spacer(minLength: 0)
                if let card = ticket.card {
                    RouteLink(value: Route.card(id: card.id)) { Label("Card", systemImage: "rectangle.on.rectangle") }
                        .font(.cCaption)
                }
                Menu {
                    moreMenu(ticket, reload)
                } label: { Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44) }
                    .accessibilityLabel("More")
            }
            if let holder = ticket.holder, !mine { Text("With \(holder)").font(.cCaption).foregroundStyle(.secondary) }
        }
    }

    /// A bug or idea that waits before players see it.
    private func held(_ ticket: TicketDetail, reload: @escaping () async -> Void) -> some View {
        // The reason on its own line, then the two choices, so neither is squeezed.
        VStack(alignment: .leading, spacing: 8) {
            Label(ticket.heldReason?.nonEmpty ?? "Waiting for you", systemImage: "eye.slash").font(.cFootnote).foregroundStyle(.orange)
            HStack(spacing: 8) {
                Button("Keep private") { update(["visibility": "private"], reload) }.glassButton()
                Button("Show it") { if ticket.publicTitle?.nonEmpty == nil { publishing = true } else { update(["visibility": "public"], reload) } }.glassButton(prominent: true)
            }
            .font(.cFootnote.weight(.semibold))
            .controlSize(.small)
        }
    }

    private func update(_ body: [String: Any], _ reload: @escaping () async -> Void) {
        Task {
            do {
                try await model.client.call("PATCH", "/api/studio/tickets/\(ticketId)", body)
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
            await reload()
            await model.refreshBadges()
        }
    }

    private func open(_ attachment: MediaAttachment) {
        if attachment.isVideo { video = VideoLink(id: attachment.url); return }
        Task {
            do { preview = try await model.client.download(attachment.url, fileName: attachment.name) }
            catch { self.error = error.localizedDescription }
        }
    }
}

/// The studio writes what the public page says; nothing from the chat goes there by itself.
private struct PublicTextView: View {
    @Environment(\.dismiss) private var dismiss
    let ticket: TicketDetail
    let save: ([String: Any]) -> Void
    @State private var title: String
    @State private var text: String

    init(ticket: TicketDetail, save: @escaping ([String: Any]) -> Void) {
        self.ticket = ticket
        self.save = save
        _title = State(initialValue: ticket.publicTitle?.nonEmpty ?? ticket.title)
        _text = State(initialValue: ticket.publicBody ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title, axis: .vertical).font(.cHeadline)
                    TextField("What everyone reads", text: $text, axis: .vertical).lineLimit(6...20)
                } footer: { Text("Anyone can read this. Files never show.") }
            }
            .navigationTitle("On the player portal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(ticket.visibility == "public" ? "Save" : "Show it") {
                        save(["publicTitle": title.trimmingCharacters(in: .whitespacesAndNewlines), "publicBody": text.trimmingCharacters(in: .whitespacesAndNewlines), "visibility": "public"])
                        dismiss()
                    }
                    .disabled(title.nonEmpty == nil)
                }
            }
        }
    }
}

/// What's known about a ticket, its duplicates and what happened to it.
private struct TicketAboutView: View {
    @Environment(\.dismiss) private var dismiss
    let ticket: TicketDetail

    var body: some View {
        NavigationStack {
            List {
                Section {
                    fact("From", ticket.contactName ?? ticket.contactEmail)
                    if let email = ticket.contactEmail?.nonEmpty, let url = URL(string: "mailto:\(email)") { Link(email, destination: url) }
                    fact("Project", ticket.project?.name)
                    fact("Version", ticket.version)
                    fact("Platform", ticket.platform)
                    fact("Fixed in", ticket.fixedIn)
                    fact("Application", ticket.stage)
                    if ticket.listed { fact("Players", ticket.visibility == "public" ? "\(ticket.votes ?? 0) \(ticket.votes == 1 ? "vote" : "votes")" : ticket.visibility == "held" ? "Waiting" : "Hidden") }
                    if let followers = ticket.followers, followers > 0 { fact("Following by email", "\(followers)") }
                }
                if let original = ticket.duplicateOf { Section("Duplicate of") { linked(original) } }
                if let duplicates = ticket.duplicates, !duplicates.isEmpty { Section("Duplicates") { ForEach(duplicates) { linked($0) } } }
                if let history = ticket.history, !history.isEmpty {
                    Section("History") {
                        ForEach(history) { event in
                            HStack {
                                Text(event.line)
                                Spacer()
                                Text([event.by, Format.relative(event.at)].compactMap { $0?.nonEmpty }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            .navigationTitle(ticket.code)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .clusterRoutes()
        }
    }

    @ViewBuilder private func fact(_ label: String, _ value: String?) -> some View {
        if let value = value?.nonEmpty { LabeledContent(label, value: value) }
    }

    private func linked(_ row: TicketDetail.Linked) -> some View {
        NavigationLink(value: Route.ticket(id: row.id)) { HStack { Text(row.code).foregroundStyle(Color.clusterAccent); Text(row.title).lineLimit(1) } }
    }
}

private struct TicketBubble: View {
    let author: String
    let text: String
    let date: Date?
    let fromStudio: Bool
    var note = false

    var body: some View {
        // The same shape, size and spacing as a chat message.
        VStack(alignment: fromStudio ? .trailing : .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(author).font(.cFootnote.weight(.semibold)).lineLimit(1)
                Text(Format.relative(date)).font(.cFootnote).foregroundStyle(.tertiary)
                if note { Label("Only the studio", systemImage: "lock.fill").font(.cFootnote).foregroundStyle(.orange) }
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
            if !text.isEmpty {
                Text(Format.markdown(text))
                    .font(.cBody)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .foregroundStyle(fromStudio && !note ? Color.black : Color.primary)
                    .background(note ? Color.orange.opacity(0.22) : fromStudio ? Color.clusterAccent : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: fromStudio ? .trailing : .leading)
        .padding(fromStudio ? .leading : .trailing, 44)
    }
}

/// Pictures and videos as thumbnails; tapping one opens it.
struct MediaStrip: View {
    @Environment(AppModel.self) private var model
    let attachments: [MediaAttachment]
    var alignment: HorizontalAlignment = .leading
    let open: (MediaAttachment) -> Void

    /// One big, or a grid of tiles that fits the bubble's width.
    private var tile: CGFloat { attachments.count == 1 ? 220 : attachments.count == 2 ? 124 : 82 }

    var body: some View {
        FlowRow(spacing: 4, alignment: alignment == .trailing ? .trailing : .leading) {
            ForEach(attachments) { attachment in
                Button { open(attachment) } label: {
                    ZStack {
                        if attachment.isVideo {
                            Rectangle().fill(Color.black.opacity(0.8))
                            Image(systemName: "play.fill").font(.title2).foregroundStyle(.white)
                        } else if !attachment.isPicture {
                            Rectangle().fill(Color(.tertiarySystemFill))
                            VStack(spacing: 6) {
                                Image(systemName: "doc.fill").font(.title2).foregroundStyle(Color.clusterAccent)
                                Text(attachment.name).font(.cCaption).lineLimit(2).multilineTextAlignment(.center)
                            }
                            .padding(8)
                        } else if let api = model.api {
                            AsyncImage(url: api.url(for: attachment.url)) { image in
                                image.resizable().scaledToFill()
                            } placeholder: { Rectangle().fill(Color(.tertiarySystemFill)) }
                        }
                    }
                    .frame(width: tile, height: attachments.count == 1 ? 160 : tile)
                    .clipShape(RoundedRectangle(cornerRadius: attachments.count > 2 ? 10 : 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(attachment.isVideo ? "Video" : attachment.isPicture ? "Picture" : "File") \(attachment.name)")
            }
        }
        .frame(maxWidth: 260)
        .frame(maxWidth: .infinity, alignment: alignment == .trailing ? .trailing : .leading)
    }
}

/// Give a ticket to a person, a team or a department.
private struct HandOnView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let picked: ([String: Any]) -> Void

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/studio/tickets-routes", as: TicketRoutes.self) }) { routes, _ in
                List {
                    places("Departments", routes.departments, "departmentId", "building.2.fill")
                    places("Teams", routes.teams, "teamId", "person.3.fill")
                    places("People", routes.people, "assigneeUserId", "person.fill")
                }
            }
            .navigationTitle("Hand it on")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }

    @ViewBuilder
    private func places(_ title: String, _ rows: [TicketRoutes.Place], _ key: String, _ symbol: String) -> some View {
        if !rows.isEmpty {
            Section(title) {
                ForEach(rows) { row in
                    Button { picked([key: row.id]); dismiss() } label: { Label(row.name, systemImage: symbol) }
                }
            }
        }
    }
}

/// Pick one of your projects.
struct ProjectPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let title: String
    let picked: (Project) async throws -> Void
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/projects", as: [Project].self).filter { $0.archived != true } }) { projects, _ in
                List {
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    if projects.isEmpty { EmptyNote(text: "No projects") }
                    ForEach(projects) { project in
                        Button {
                            busy = true
                            Task {
                                do { try await picked(project); dismiss() }
                                catch { self.error = error.localizedDescription }
                                busy = false
                            }
                        } label: {
                            HStack {
                                Circle().fill(Color(hex: project.color) ?? .clusterAccent).frame(width: 10, height: 10)
                                Text(project.name).font(.cBody)
                            }
                        }
                        .disabled(busy)
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}
