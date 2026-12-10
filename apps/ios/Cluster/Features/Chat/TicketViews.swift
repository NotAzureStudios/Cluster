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
                        Text("Unclaimed").tag("open")
                        Text("Mine").tag("mine")
                        Text("Teams").tag("teams")
                        Text("All").tag("all")
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                if tickets.isEmpty { EmptyNote(text: done ? "Nothing finished here yet" : "Nothing waiting here") }
                ForEach(tickets) { ticket in
                    NavigationLink(value: Route.ticket(id: ticket.id)) { TicketRowView(ticket: ticket) }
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
        case "help": "Help"
        case "feedback": "Feedback"
        case "application": "Application"
        default: "Request"
        }
    }
    static func color(_ kind: String) -> Color {
        switch kind {
        case "bug": .red
        case "help": .clusterAccent
        case "feedback": .purple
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
                    Pill(text: TicketKind.label(ticket.kind), color: TicketKind.color(ticket.kind))
                    Text(ticket.title).font(.cHeadline).lineLimit(1)
                    Spacer(minLength: 6)
                    Text(Format.relative(ticket.lastActivityAt)).font(.cCaption).foregroundStyle(.secondary)
                }
                if let preview = ticket.preview?.nonEmpty {
                    Text(preview).font(.cFootnote).foregroundStyle(.secondary).lineLimit(2)
                }
                let context = [ticket.assignee?.name ?? "Unassigned", ticket.project?.name, ticket.contactName].compactMap { $0?.nonEmpty }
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

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio/tickets/\(ticketId)", as: TicketDetail.self) }) { ticket, reload in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    TicketBubble(author: ticket.contactName ?? "Requester", text: ticket.body, date: ticket.createdAt, fromStudio: false)
                    if let attachments = ticket.attachments, !attachments.isEmpty {
                        MediaStrip(attachments: attachments, alignment: .leading) { open($0) }
                    }
                    ForEach(ticket.messages) { message in
                        TicketBubble(author: message.author ?? (message.fromStudio ? "Studio" : ticket.contactName ?? "Requester"),
                                     text: message.body, date: message.createdAt, fromStudio: message.fromStudio)
                    }
                }
                .padding()
            }
            .defaultScrollAnchor(.bottom)
            // The ticket stays at the top while its thread scrolls, like a conversation.
            .safeAreaInset(edge: .top, spacing: 0) {
                header(ticket, reload: reload)
                    .padding(.horizontal)
                    .padding(.vertical, 10)
                    .background(.bar)
            }
            .safeAreaInset(edge: .bottom) {
                if ticket.status != "closed" {
                    Composer(placeholder: "Reply") { text in
                        try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/messages", ["body": text])
                        await reload()
                    }
                }
            }
            .onChange(of: model.ticketsChanged) { Task { await reload() } }
            .sheet(isPresented: $addingCard) {
                ProjectPicker(title: "Add to a project board") { project in
                    struct Made: Decodable { let cardId: String }
                    _ = try await model.client.call("POST", "/api/studio/tickets/\(ticketId)/card", ["projectId": project.id], as: Made.self)
                    await reload()
                }
            }
        }
        .navigationTitle("Ticket")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { link in StreamingVideo(path: link.id) }
    }

    @ViewBuilder
    private func header(_ ticket: TicketDetail, reload: @escaping () async -> Void) -> some View {
        let mine = ticket.assigneeUserId != nil && ticket.assigneeUserId == model.user?.id
        VStack(alignment: .leading, spacing: 8) {
            Text(ticket.title).font(.cTitle)
            Text([ticket.code, TicketKind.label(ticket.kind), ticket.audience == "client" ? "Client" : "Player", ticket.contactName, ticket.contactEmail]
                .compactMap { $0?.nonEmpty }.joined(separator: " · "))
                .font(.cCaption)
                .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                Menu {
                    Picker("Status", selection: Binding(get: { ticket.status }, set: { value in update(["status": value], reload) })) {
                        ForEach(TicketStatus.allCases) { Text($0.label).tag($0.rawValue) }
                    }
                } label: { Pill(text: TicketStatus.label(ticket.status)) }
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
                Spacer()
                if let card = ticket.cardId {
                    NavigationLink(value: Route.card(id: card)) { Label("Card", systemImage: "rectangle.on.rectangle") }
                        .font(.cCaption)
                } else {
                    Button("Add card", systemImage: "plus.rectangle.on.rectangle") { addingCard = true }
                        .font(.cCaption)
                        .labelStyle(.titleAndIcon)
                }
            }
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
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

private struct TicketBubble: View {
    let author: String
    let text: String
    let date: Date?
    let fromStudio: Bool

    var body: some View {
        VStack(alignment: fromStudio ? .trailing : .leading, spacing: 3) {
            Text("\(author) · \(Format.relative(date))").font(.cCaption).foregroundStyle(.secondary)
            Text(Format.markdown(text))
                .font(.cCallout)
                .padding(10)
                .foregroundStyle(fromStudio ? Color.black : Color.primary)
                .background(fromStudio ? Color.clusterAccent : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .textSelection(.enabled)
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
                .accessibilityLabel(attachment.isVideo ? "Video \(attachment.name)" : "Picture \(attachment.name)")
            }
        }
        .frame(maxWidth: .infinity, alignment: alignment == .trailing ? .trailing : .leading)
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
