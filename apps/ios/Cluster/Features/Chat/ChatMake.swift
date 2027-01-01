import SwiftUI

/// What can be made from a message, or sent from the + menu.
enum MakeKind: String, Identifiable, CaseIterable {
    case card, ticket, event, note, poll, later

    var id: String { rawValue }
    static let fromMessage: [MakeKind] = [.card, .ticket, .event, .note]

    var label: String {
        switch self {
        case .card: "Card"
        case .ticket: "Ticket"
        case .event: "Event"
        case .note: "Note"
        case .poll: "Poll"
        case .later: "Send later"
        }
    }
    var title: String { self == .later ? label : "New \(label.lowercased())" }
    var action: String {
        switch self {
        case .poll: "Ask"
        case .later: "Schedule"
        case .note: "Make"
        default: "Add"
        }
    }
    var icon: String {
        switch self {
        case .card: "rectangle.on.rectangle"
        case .ticket: "ticket"
        case .event: "calendar.badge.plus"
        case .note: "note.text"
        case .poll: "chart.bar.xaxis"
        case .later: "clock"
        }
    }
}

/// The chat something is made in.
struct MakeContext {
    let conversationId: String
    let outside: Bool
    let projectId: String?
    let people: [ChatPerson]
    var threadId: String? = nil
}

struct MakeRequest: Identifiable {
    let kind: MakeKind
    let text: String
    var message: ChatMessage? = nil
    var id: String { kind.rawValue + (message?.id ?? "") }
}

/// Turns a message, or a few words, into something. What's made shows in the chat.
struct MakeSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let request: MakeRequest
    let context: MakeContext
    /// The message it put in the chat; nil for one that waits.
    let done: (ChatMessage?) -> Void

    @State private var title: String
    @State private var details: String
    @State private var listId = ""
    @State private var boards: [ChatBoards.Project]?
    @State private var ticketKind = "bug"
    @State private var shown = false
    @State private var at: Date
    @State private var minutes = 60
    @State private var options = ["", ""]
    @State private var multiple = false
    @State private var busy = false
    @State private var error: String?

    private var kind: MakeKind { request.kind }

    init(request: MakeRequest, context: MakeContext, done: @escaping (ChatMessage?) -> Void) {
        self.request = request
        self.context = context
        self.done = done
        let text = request.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lines = text.components(separatedBy: "\n")
        let found = MessageDetectors.firstDate(in: text)
        let bare = request.kind == .event ? found.map { text.replacingOccurrences(of: $0.text, with: "").components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ") } : nil
        _title = State(initialValue: String((bare ?? lines[0]).prefix(120)))
        _details = State(initialValue: lines.count > 1 || lines[0].count > 120 ? text : "")
        _at = State(initialValue: found?.date.flatMap { $0 > .now ? $0 : nil } ?? WhenPicker.tomorrow)
    }

    private var filled: [String] { options.compactMap(\.nonEmpty) }
    private var ready: Bool {
        switch kind {
        case .card: title.nonEmpty != nil && !listId.isEmpty
        case .poll: title.nonEmpty != nil && filled.count > 1
        case .later: at > Date.now.addingTimeInterval(40)
        case .event: title.nonEmpty != nil && at > .now
        default: title.nonEmpty != nil
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if kind == .later {
                    Section { Text(request.text).font(.cCallout).lineLimit(6) }
                } else {
                    Section { TextField(kind == .poll ? "Question" : "Title", text: $title, axis: .vertical).font(.cHeadline) }
                }
                if kind == .ticket {
                    Section {
                        Picker("Type", selection: $ticketKind) {
                            ForEach([("bug", "Bug"), ("idea", "Idea"), ("support", "Support"), ("request", "Request")], id: \.0) { Text($0.1).tag($0.0) }
                        }
                        if ticketKind == "bug" || ticketKind == "idea" { Toggle("Show on the player portal", isOn: $shown) }
                    }
                }
                if [.card, .ticket, .note].contains(kind) {
                    Section { TextField(kind == .note ? "Text" : "Details", text: $details, axis: .vertical).lineLimit(3...10) }
                }
                if kind == .card { Section { ListPicker(projects: boards, listId: $listId) } }
                if kind == .poll { choices }
                if kind == .event || kind == .later { Section { WhenPicker(date: $at) } }
                if kind == .event {
                    Picker("Length", selection: $minutes) {
                        ForEach([(15, "15 min"), (30, "30 min"), (60, "1 hour"), (120, "2 hours")], id: \.0) { Text($0.1).tag($0.0) }
                    }
                }
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            }
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button(kind.action) { run() }.disabled(!ready) }
                }
            }
        }
        .task {
            guard kind == .card else { return }
            let found = (try? await model.client.get("/api/chat/boards", as: ChatBoards.self).projects) ?? []
            let project = found.first { $0.id == context.projectId } ?? (found.count == 1 ? found[0] : nil)
            listId = project?.boards.first?.lists.first { $0.isDone != true }?.id ?? ""
            boards = found
        }
    }

    private var choices: some View {
        Section {
            ForEach(options.indices, id: \.self) { index in
                HStack {
                    TextField("Choice \(index + 1)", text: $options[index])
                    if options.count > 2 {
                        Button { options.remove(at: index) } label: { Image(systemName: "xmark.circle.fill") }
                            .buttonStyle(.plain).foregroundStyle(.secondary).accessibilityLabel("Remove choice \(index + 1)")
                    }
                }
            }
            if options.count < 10 { Button("Add a choice", systemImage: "plus") { options.append("") } }
            Toggle("Pick more than one", isOn: $multiple)
        }
    }

    private struct Made: Decodable {
        struct Inner: Decodable { let id: String }
        let id: String?
        let event: Inner?
    }

    private func run() {
        busy = true
        error = nil
        Task {
            do {
                let name = title.trimmingCharacters(in: .whitespacesAndNewlines), text = details.trimmingCharacters(in: .whitespacesAndNewlines)
                switch kind {
                case .card:
                    try await share("card", model.client.call("POST", "/api/cards", ["listId": listId, "title": name, "description": text], as: Made.self))
                case .ticket:
                    let listed = ticketKind == "bug" || ticketKind == "idea"
                    let body: [String: Any] = ["kind": ticketKind, "title": name, "body": text, "projectId": context.projectId ?? NSNull() as Any, "public": shown && listed]
                    try await share("ticket", model.client.call("POST", "/api/studio/tickets", body, as: Made.self))
                case .note:
                    try await share("library", model.client.call("POST", "/api/library", ["title": name, "type": "note", "body": text.nonEmpty ?? request.text, "parentId": NSNull()], as: Made.self))
                case .event:
                    var body: [String: Any] = [
                        "title": name, "eventType": "event", "allDay": false, "startsAt": ClusterDate.string(at), "endsAt": ClusterDate.string(at.addingTimeInterval(Double(minutes) * 60)),
                        "timezone": TimeZone.current.identifier, "visibility": context.projectId == nil ? "participants" : "project",
                        "attendeeIds": context.people.filter { $0.external != true }.map(\.id), "reminderAudience": "participants", "reminderMinutes": 15,
                    ]
                    if let projectId = context.projectId { body["projectId"] = projectId }
                    try await share("event", model.client.call("POST", "/api/calendar/events", body, as: Made.self))
                case .poll:
                    done(try await send(["body": name, "poll": ["options": filled, "multiple": multiple] as [String: Any]]))
                case .later:
                    try await model.client.call("POST", "/api/chat/conversations/\(context.conversationId)/messages", ["body": request.text, "sendAt": ClusterDate.string(at)])
                    done(nil)
                }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }

    private func share(_ kind: String, _ made: Made) async throws {
        guard let id = made.event?.id ?? made.id else { return }
        var body: [String: Any] = ["body": "", "objects": [["kind": kind, "id": id]]]
        if context.outside { body["note"] = true }
        if let message = request.message { body["replyToId"] = message.id }
        done(try await send(body))
    }

    private func send(_ body: [String: Any]) async throws -> ChatMessage {
        var body = body
        if let thread = request.message?.threadId ?? context.threadId { body["threadId"] = thread }
        return try await model.client.call("POST", "/api/chat/conversations/\(context.conversationId)/messages", body, as: ChatSent.self).message
    }
}

/// Project, board and list in one menu.
struct ListPicker: View {
    let projects: [ChatBoards.Project]?
    @Binding var listId: String

    var body: some View {
        if let projects {
            if projects.isEmpty {
                Text("There's no board you can add to.").font(.cFootnote).foregroundStyle(.secondary)
            } else {
                Picker("Goes in", selection: $listId) {
                    Text("Pick a list").tag("")
                    ForEach(projects) { project in
                        ForEach(project.boards) { board in
                            Section("\(project.name) · \(board.name)") {
                                ForEach(board.lists) { Text($0.title).tag($0.id) }
                            }
                        }
                    }
                }
            }
        } else {
            ProgressView().frame(maxWidth: .infinity)
        }
    }
}

/// A few obvious times, or any other.
struct WhenPicker: View {
    @Binding var date: Date

    static var tomorrow: Date { at(days: 1, hour: 9) }
    private static func at(days: Int, hour: Int) -> Date {
        let calendar = Calendar.current, day = calendar.date(byAdding: .day, value: days, to: .now) ?? .now
        return calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
    }

    static func choices() -> [(String, Date)] {
        let calendar = Calendar.current
        let monday = (9 - calendar.component(.weekday, from: .now)) % 7
        var choices = [("In an hour", Date.now.addingTimeInterval(3_600))]
        if calendar.component(.hour, from: .now) < 17 { choices.append(("This evening", at(days: 0, hour: 18))) }
        return choices + [("Tomorrow at 9", tomorrow), ("Monday at 9", at(days: monday == 0 ? 7 : monday, hour: 9))]
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(Self.choices(), id: \.0) { label, choice in
                    Button(label) { date = choice }.font(.cCaption).glassButton().controlSize(.small)
                }
            }
        }
        DatePicker("When", selection: $date, in: Date.now...)
    }
}
