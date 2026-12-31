import QuickLook
import SwiftUI

/// Player and client tickets: up for grabs, mine, my teams' and all, like the web's Tickets inbox.
struct TicketsView: View {
    @Environment(AppModel.self) private var model
    @State private var view = "open"
    @State private var done = false

    var body: some View {
        Loader(load: load) { tickets, reload in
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
        .id("\(view)-\(done)")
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
                    Text(ticket.title).font(.cHeadline).lineLimit(1)
                    Spacer(minLength: 6)
                    Text(Format.relative(ticket.lastActivityAt)).font(.cCaption).foregroundStyle(.secondary)
                }
                if let preview = ticket.preview?.nonEmpty {
                    Text(preview).font(.cFootnote).foregroundStyle(.secondary).lineLimit(2)
                }
                let votes = (ticket.votes ?? 0) > 1 ? "\(ticket.votes ?? 0) votes" : nil
                let context = [TicketKind.label(ticket.kind), ticket.statusLabel, ticket.assignee?.name, ticket.project?.name, ticket.contactName, votes].compactMap { $0?.nonEmpty }
                Text(context.joined(separator: " · ")).font(.cCaption).foregroundStyle(.tertiary).lineLimit(1)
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

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio/tickets/\(ticketId)", as: TicketDetail.self) }) { ticket, reload in
            ScrollView { thread(ticket).padding() }
                .defaultScrollAnchor(.bottom)
                // The ticket stays at the top while its thread scrolls, like a conversation.
                .safeAreaInset(edge: .top, spacing: 0) {
                    header(ticket, reload: reload)
                        .padding(.horizontal)
                        .padding(.vertical, 10)
                        .background(.bar)
                }
                .safeAreaInset(edge: .bottom) { composer(reload) }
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
        .navigationTitle("Ticket")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { link in StreamingVideo(path: link.id) }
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

    private func composer(_ reload: @escaping () async -> Void) -> some View {
        VStack(spacing: 0) {
            Picker("Who sees it", selection: $note) {
                Text("Reply to them").tag(false)
                Label("Note for the studio", systemImage: "lock.fill").tag(true)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            Composer(placeholder: note ? "Note" : "Reply") { text in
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
                    Picker("Status", selection: Binding(get: { ticket.status }, set: { value in update(["status": value], reload) })) {
                        ForEach(ticket.statuses ?? []) { Text($0.label).tag($0.id) }
                    }
                } label: { Pill(text: ticket.statusLabel ?? ticket.status) }
                Menu {
                    Picker("Priority", selection: Binding(get: { ticket.priority ?? "normal" }, set: { value in update(["priority": value], reload) })) {
                        ForEach(TicketPriority.allCases) { Text($0.label).tag($0.rawValue) }
                    }
                } label: { Pill(text: TicketPriority(rawValue: ticket.priority ?? "normal")?.label ?? "Normal", color: Priority.color(ticket.priority == "normal" ? nil : ticket.priority)) }
                Button(mine ? "Let go" : ticket.assigneeUserId == nil ? "Claim" : "Take over") {
                    update(["assigneeUserId": mine ? NSNull() : (model.user?.id ?? "") as Any], reload)
                }
                .font(.cCaption)
                .glassButton()
                .controlSize(.small)
                Spacer(minLength: 0)
                if let card = ticket.card {
                    RouteLink(value: Route.card(id: card.id)) { Label("Card", systemImage: "rectangle.on.rectangle") }
                        .font(.cCaption)
                }
                Menu {
                    Button("Hand it on", systemImage: "arrowshape.turn.up.right") { handingOn = true }
                    if ticket.card == nil { Button("Add to a board", systemImage: "plus.rectangle.on.rectangle") { addingCard = true } }
                } label: { Image(systemName: "ellipsis.circle").font(.system(size: 18)) }
                    .accessibilityLabel("More")
            }
            if let holder = ticket.holder, !mine { Text("With \(holder)").font(.cCaption).foregroundStyle(.secondary) }
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
        }
    }

    /// A bug or idea that waits before players see it.
    private func held(_ ticket: TicketDetail, reload: @escaping () async -> Void) -> some View {
        HStack(spacing: 8) {
            Label(ticket.heldReason?.nonEmpty ?? "Waiting for you", systemImage: "eye.slash").font(.cFootnote).foregroundStyle(.orange).lineLimit(2)
            Spacer(minLength: 4)
            Button("Keep private") { update(["visibility": "private"], reload) }.glassButton()
            Button("Show it") { update(["visibility": "public"], reload) }.glassButton(prominent: true)
        }
        .font(.cCaption)
        .controlSize(.small)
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

private struct TicketBubble: View {
    let author: String
    let text: String
    let date: Date?
    let fromStudio: Bool
    var note = false

    var body: some View {
        VStack(alignment: fromStudio ? .trailing : .leading, spacing: 3) {
            Text("\(author) · \(Format.relative(date))\(note ? " · Only the studio" : "")").font(.cCaption).foregroundStyle(note ? Color.orange : Color.secondary)
            if !text.isEmpty {
                Text(Format.markdown(text))
                    .font(.cCallout)
                    .padding(10)
                    .foregroundStyle(fromStudio && !note ? Color.black : Color.primary)
                    .background(note ? Color.orange.opacity(0.22) : fromStudio ? Color.clusterAccent : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: fromStudio ? .trailing : .leading)
        .padding(fromStudio ? .leading : .trailing, 40)
    }
}

/// Pictures and videos as thumbnails; tapping one opens it.
struct MediaStrip: View {
    @Environment(AppModel.self) private var model
    let attachments: [MediaAttachment]
    var alignment: HorizontalAlignment = .leading
    let open: (MediaAttachment) -> Void

    var body: some View {
        HStack(spacing: 6) {
            ForEach(attachments) { attachment in
                Button { open(attachment) } label: {
                    ZStack {
                        if attachment.isVideo {
                            Rectangle().fill(Color.black.opacity(0.8))
                            Image(systemName: "play.fill").font(.system(size: 22)).foregroundStyle(.white)
                        } else if !attachment.isPicture {
                            Rectangle().fill(Color(.tertiarySystemFill))
                            VStack(spacing: 6) {
                                Image(systemName: "doc.fill").font(.system(size: 22)).foregroundStyle(Color.clusterAccent)
                                Text(attachment.name).font(.cCaption).lineLimit(2).multilineTextAlignment(.center)
                            }
                            .padding(8)
                        } else if let api = model.api {
                            AsyncImage(url: api.url(for: attachment.url)) { image in
                                image.resizable().scaledToFill()
                            } placeholder: { Rectangle().fill(Color(.tertiarySystemFill)) }
                        }
                    }
                    .frame(width: attachments.count == 1 ? 220 : 110, height: attachments.count == 1 ? 160 : 110)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(attachment.isVideo ? "Video" : attachment.isPicture ? "Picture" : "File") \(attachment.name)")
            }
        }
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
