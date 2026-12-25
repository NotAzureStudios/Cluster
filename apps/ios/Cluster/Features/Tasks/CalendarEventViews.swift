import SwiftUI

/// One calendar event as the server keeps it. Only the fields the app shows.
struct CalendarEventDetail: Decodable, Identifiable {
    struct ProjectRef: Decodable { let id: String; let name: String }
    struct Meeting: Decodable {
        let organizerId: String?
        let agenda: String?
        let rsvp: [String: String]

        private enum Keys: String, CodingKey { case organizerId, agenda, rsvp }
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Keys.self)
            organizerId = try? container.decodeIfPresent(String.self, forKey: .organizerId)
            agenda = try? container.decodeIfPresent(String.self, forKey: .agenda)
            rsvp = (try? container.decodeIfPresent([String: String].self, forKey: .rsvp)) ?? [:]
        }
    }

    let id: String
    let title: String
    let startsAt: Date
    let endsAt: Date?
    let allDay: Bool?
    let color: String?
    let location: String?
    let description: String?
    let notes: String?
    let externalUrl: String?
    let eventType: String?
    let ownerId: String?
    let attendeeIds: [String]?
    let recurrenceRule: String?
    let revision: Int?
    let project: ProjectRef?
    let meeting: Meeting?

    var repeats: Bool { recurrenceRule?.nonEmpty != nil }
}

/// An event's details: when, where, who, your reply to a meeting, and edit or delete.
struct CalendarEventView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeDetail) private var closeDetail
    let eventId: String
    /// The date opened, for one date of a repeating event.
    var occurrence: Date? = nil

    @State private var editing: CalendarEventDetail?
    @State private var confirmingDelete = false
    @State private var moving: CalendarEventDetail?
    @State private var confirmingCancel = false
    @State private var error: String?
    @State private var people: [String: Profile] = [:]

    var body: some View {
        Loader(load: { try await model.client.get("/api/calendar/events/\(eventId)", as: CalendarEventDetail.self) }) { event, reload in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 8) {
                            RoundedRectangle(cornerRadius: 2).fill(Color(hex: event.color) ?? .clusterAccent).frame(width: 4, height: 22)
                            Text(event.title).font(.cTitle)
                        }
                        Text(Self.when(event, at: occurrence)).font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                Section {
                    if event.repeats { Label("Repeats", systemImage: "repeat") }
                    if let place = event.location?.nonEmpty {
                        Label(place, systemImage: "mappin.and.ellipse")
                    }
                    if let project = event.project {
                        RouteLink(value: Route.project(id: project.id, name: project.name)) {
                            Label(project.name, systemImage: "folder")
                        }
                    }
                    if let link = event.externalUrl?.nonEmpty, let url = URL(string: link) {
                        Link(destination: url) { Label("Open link", systemImage: "link") }
                    }
                }
                if let meeting = event.meeting, let me = model.user?.id, isParticipant(event, me) {
                    Section("Your reply") {
                        Picker("Going?", selection: Binding(get: { meeting.rsvp[me] ?? "pending" }, set: { answer in
                            Task { await rsvp(event, answer, reload) }
                        })) {
                            Text("No reply").tag("pending")
                            Text("Going").tag("accepted")
                            Text("Maybe").tag("tentative")
                            Text("Not going").tag("declined")
                        }
                        .pickerStyle(.segmented)
                    }
                }
                let invited = ([event.meeting?.organizerId ?? event.ownerId].compactMap { $0 } + (event.attendeeIds ?? []))
                    .reduce(into: [String]()) { list, id in if !list.contains(id) { list.append(id) } }
                if !invited.isEmpty {
                    Section("People") {
                        ForEach(invited, id: \.self) { id in
                            HStack(spacing: 10) {
                                let person = people[id]
                                Avatar(name: person?.name ?? "?", url: person?.avatarUrl, accent: person?.personalAccentColor, size: 26)
                                Text(person?.name ?? "Someone").font(.cBody)
                                Spacer()
                                if id == (event.meeting?.organizerId ?? event.ownerId) {
                                    Text("Organizer").font(.cCaption).foregroundStyle(.secondary)
                                } else if let answer = event.meeting?.rsvp[id] {
                                    Text(Self.answerLabel(answer)).font(.cCaption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                if let agenda = event.meeting?.agenda?.nonEmpty {
                    Section("Agenda") { Text(Format.markdown(agenda)).font(.cCallout) }
                }
                if let details = event.description?.nonEmpty {
                    Section("Description") { Text(Format.markdown(details)).font(.cCallout) }
                }
                if let notes = event.notes?.nonEmpty {
                    Section("Notes") { Text(Format.markdown(notes)).font(.cCallout) }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if event.repeats {
                            if occurrence != nil {
                                Button("Move this date", systemImage: "calendar.badge.clock") { moving = event }
                                Button("Cancel this date", systemImage: "calendar.badge.minus") { confirmingCancel = true }
                                Divider()
                            }
                            Button("Edit every date", systemImage: "pencil") { editing = event }
                            Button("Delete every date", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        } else {
                            Button("Edit", systemImage: "pencil") { editing = event }
                            Button("Delete", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        }
                    } label: { Image(systemName: "ellipsis.circle") }
                }
            }
            .sheet(item: $editing) { event in
                CalendarEventEditor(event: event) { await reload() }
            }
            .sheet(item: $moving) { event in
                if let occurrence {
                    MoveOccurrenceSheet(event: event, occurrence: occurrence) { dismiss(); closeDetail() }
                }
            }
            .confirmationDialog(event.repeats ? "Delete every date of this event?" : "Delete this event?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button(event.repeats ? "Delete every date" : "Delete event", role: .destructive) { Task { await delete(event) } }
            } message: {
                Text("It's removed for everyone invited.")
            }
            .confirmationDialog("Cancel this date only?", isPresented: $confirmingCancel, titleVisibility: .visible) {
                Button("Cancel this date", role: .destructive) { Task { await cancelOccurrence(event) } }
            } message: {
                Text("The other dates stay as they are.")
            }
        }
        .navigationTitle("Event")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            let everyone = (try? await model.client.get("/api/users", as: [Profile].self)) ?? []
            people = Dictionary(everyone.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        }
    }

    private func isParticipant(_ event: CalendarEventDetail, _ me: String) -> Bool {
        event.meeting?.organizerId == me || (event.attendeeIds ?? []).contains(me)
    }

    private func rsvp(_ event: CalendarEventDetail, _ answer: String, _ reload: () async -> Void) async {
        error = nil
        do {
            try await model.client.call("PATCH", "/api/calendar/events/\(event.id)/rsvp", ["status": answer, "expectedRevision": event.revision ?? 1])
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }

    private func delete(_ event: CalendarEventDetail) async {
        error = nil
        do {
            try await model.client.call("DELETE", "/api/calendar/events/\(event.id)?expectedRevision=\(event.revision ?? 1)")
            dismiss(); closeDetail()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func cancelOccurrence(_ event: CalendarEventDetail) async {
        guard let occurrence else { return }
        error = nil
        do {
            try await model.client.call("PATCH", "/api/calendar/events/\(event.id)/occurrence", [
                "occurrenceStartsAt": Delivery.iso(occurrence), "action": "cancel", "expectedRevision": event.revision ?? 1,
            ])
            dismiss(); closeDetail()
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// When the event happens, or when the opened date of a repeating event happens.
    static func when(_ event: CalendarEventDetail, at occurrence: Date?) -> String {
        guard let occurrence, event.repeats else { return when(event) }
        let length = event.endsAt.map { $0.timeIntervalSince(event.startsAt) } ?? 0
        let day = occurrence.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
        if event.allDay == true { return "\(day), all day" }
        return length > 0 ? "\(day), \(Format.time(occurrence)) to \(Format.time(occurrence.addingTimeInterval(length)))" : "\(day), \(Format.time(occurrence))"
    }

    static func when(_ event: CalendarEventDetail) -> String {
        let calendar = Calendar.current
        if event.allDay == true {
            let first = event.startsAt.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
            // All-day events end at the start of the day after.
            guard let ends = event.endsAt, let last = calendar.date(byAdding: .day, value: -1, to: ends),
                  !calendar.isDate(last, inSameDayAs: event.startsAt), last > event.startsAt else { return "\(first), all day" }
            return "\(first) to \(last.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())), all day"
        }
        let day = event.startsAt.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
        guard let ends = event.endsAt else { return "\(day), \(Format.time(event.startsAt))" }
        if calendar.isDate(ends, inSameDayAs: event.startsAt) {
            return "\(day), \(Format.time(event.startsAt)) to \(Format.time(ends))"
        }
        return "\(day), \(Format.time(event.startsAt)) to \(ends.formatted(date: .abbreviated, time: .shortened))"
    }

    static func answerLabel(_ answer: String) -> String {
        switch answer {
        case "accepted": "Going"
        case "tentative": "Maybe"
        case "declined": "Not going"
        default: "No reply"
        }
    }
}

/// Changes an event's title, time, place and notes. Every other field the
/// server holds is sent back as it was, so nothing set on the web is lost.
private struct CalendarEventEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let event: CalendarEventDetail
    let saved: () async -> Void

    @State private var title: String
    @State private var allDay: Bool
    @State private var starts: Date
    @State private var ends: Date
    @State private var location: String
    @State private var notes: String
    @State private var details = ""
    @State private var agenda = ""
    @State private var attendees: Set<String> = []
    @State private var rooms: Set<String> = []
    @State private var people: [Profile] = []
    @State private var resources: [ScheduleResource] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?
    @State private var conflict: String?

    /// Fields the server's event form takes, copied from what it sent.
    private static let keptFields = [
        "projectId", "description", "color", "externalUrl", "eventType", "status", "ownerId", "attendeeIds", "delegateIds",
        "visibility", "timezone", "attachmentIds", "decisionIds", "actionItemIds", "reminderMinutes", "reminderAudience",
        "recurrenceRule", "recurrenceEndDate", "ticketId",
    ]

    init(event: CalendarEventDetail, saved: @escaping () async -> Void) {
        self.event = event
        self.saved = saved
        let allDay = event.allDay == true
        let calendar = Calendar.current
        let end = event.endsAt ?? event.startsAt.addingTimeInterval(3600)
        _title = State(initialValue: event.title)
        _allDay = State(initialValue: allDay)
        _starts = State(initialValue: event.startsAt)
        _ends = State(initialValue: allDay ? max(event.startsAt, calendar.date(byAdding: .day, value: -1, to: end) ?? end) : end)
        _location = State(initialValue: event.location ?? "")
        _notes = State(initialValue: event.notes ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section { TextField("Title", text: $title) }
                Section {
                    Toggle("All day", isOn: $allDay.animation())
                    DatePicker("Starts", selection: $starts, displayedComponents: allDay ? .date : [.date, .hourAndMinute])
                    DatePicker("Ends", selection: $ends, in: starts..., displayedComponents: allDay ? .date : [.date, .hourAndMinute])
                }
                Section { TextField("Location", text: $location) }
                MeetingFieldsForm(people: people, resources: resources, attendees: $attendees, rooms: $rooms, agenda: $agenda)
                Section {
                    TextField("Description", text: $details, axis: .vertical).lineLimit(2...8)
                    TextField("Notes", text: $notes, axis: .vertical).lineLimit(3...8)
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .disabled(!loaded)
            .clusterScreen()
            .task { await loadExtras() }
            .navigationTitle("Edit event")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save(allowConflicts: false) } }
                        .disabled(title.nonEmpty == nil || busy)
                }
            }
            .onChange(of: starts) { old, new in
                ends = max(new, ends.addingTimeInterval(new.timeIntervalSince(old)))
            }
            .confirmationDialog("Scheduling conflict", isPresented: Binding(get: { conflict != nil }, set: { if !$0 { conflict = nil } }), titleVisibility: .visible) {
                Button("Save anyway") { Task { await save(allowConflicts: true) } }
            } message: {
                Text(conflict ?? "")
            }
        }
    }

    private func loadExtras() async {
        async let everyone = Assignable.load(model)
        async let rooms = try? model.client.get("/api/schedule/resources", as: [ScheduleResource].self)
        if let current = try? await model.client.json("/api/calendar/events/\(event.id)") {
            attendees = Set(current["attendeeIds"] as? [String] ?? [])
            details = current["description"] as? String ?? ""
            if let meeting = current["meeting"] as? [String: Any] {
                agenda = meeting["agenda"] as? String ?? ""
                self.rooms = Set((meeting["resources"] as? [[String: Any]] ?? []).compactMap { $0["resourceId"] as? String })
            }
        }
        people = await everyone
        resources = (await rooms ?? []).filter { $0.status != "retired" }
        loaded = true
    }

    private func save(allowConflicts: Bool) async {
        guard let name = title.nonEmpty else { return }
        busy = true
        defer { busy = false }
        error = nil
        do {
            // Start from the event as it is now, so fields set elsewhere stay.
            let current = try await model.client.json("/api/calendar/events/\(event.id)")
            var body: [String: Any] = [:]
            for key in Self.keptFields {
                if let value = current[key], !(value is NSNull) { body[key] = value }
            }
            let calendar = Calendar.current
            let start = allDay ? calendar.startOfDay(for: starts) : starts
            let end = allDay ? (calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: ends)) ?? ends) : ends
            body["title"] = name
            body["allDay"] = allDay
            body["startsAt"] = ClusterDate.string(start)
            body["endsAt"] = ClusterDate.string(end)
            body["location"] = location.nonEmpty.map { $0 as Any } ?? NSNull()
            body["notes"] = notes.nonEmpty.map { $0 as Any } ?? NSNull()
            body["expectedRevision"] = (current["revision"] as? NSNumber)?.intValue ?? event.revision ?? 1
            body["attendeeIds"] = Array(attendees)
            body["description"] = details.nonEmpty.map { $0 as Any } ?? NSNull()
            let existing = current["meeting"] as? [String: Any]
            if existing != nil || agenda.nonEmpty != nil || !rooms.isEmpty {
                let quantities = Dictionary(((existing?["resources"] as? [[String: Any]]) ?? []).compactMap { item -> (String, Int)? in
                    guard let id = item["resourceId"] as? String else { return nil }
                    return (id, (item["quantity"] as? NSNumber)?.intValue ?? 1)
                }, uniquingKeysWith: { first, _ in first })
                let picked = rooms.map { ["resourceId": $0, "quantity": quantities[$0] ?? 1] as [String: Any] }
                body["meeting"] = ["agenda": agenda.nonEmpty.map { $0 as Any } ?? NSNull(), "resources": picked, "allowConflicts": allowConflicts] as [String: Any]
            } else {
                body["meeting"] = NSNull()
            }
            try await model.client.call("PUT", "/api/calendar/events/\(event.id)", body)
            await saved()
            dismiss()
        } catch let failure as APIError where failure.code == "MEETING_SCHEDULER_CONFLICT" && !allowConflicts {
            conflict = failure.message
        } catch let failure as APIError where failure.code == "REVISION_CONFLICT" {
            error = "Someone else changed this event. Close and reopen it, then try again."
        } catch {
            self.error = error.localizedDescription
        }
    }
}


/// Moves one date of a repeating event; the rest of the series stays put.
private struct MoveOccurrenceSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let event: CalendarEventDetail
    let occurrence: Date
    let moved: () -> Void

    @State private var starts: Date
    @State private var ends: Date
    @State private var busy = false
    @State private var error: String?

    init(event: CalendarEventDetail, occurrence: Date, moved: @escaping () -> Void) {
        self.event = event
        self.occurrence = occurrence
        self.moved = moved
        let length = max(15 * 60, event.endsAt.map { $0.timeIntervalSince(event.startsAt) } ?? 3600)
        _starts = State(initialValue: occurrence)
        _ends = State(initialValue: occurrence.addingTimeInterval(length))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker("Starts", selection: $starts)
                        .onChange(of: starts) { old, new in ends = ends.addingTimeInterval(new.timeIntervalSince(old)) }
                    DatePicker("Ends", selection: $ends, in: starts...)
                } footer: {
                    Text("Only this date moves. Everyone invited sees the new time.")
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .navigationTitle("Move this date")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Moving…" : "Move") { Task { await move() } }.disabled(busy || ends <= starts)
                }
            }
        }
    }

    private func move() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.client.call("PATCH", "/api/calendar/events/\(event.id)/occurrence", [
                "occurrenceStartsAt": Delivery.iso(occurrence), "action": "reschedule", "expectedRevision": event.revision ?? 1,
                "startsAt": Delivery.iso(starts), "endsAt": Delivery.iso(ends),
            ])
            dismiss()
            moved()
        } catch {
            self.error = error.localizedDescription
        }
    }
}


struct ScheduleResource: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let type: String?
    let location: String?
    let status: String?
}

/// Who's invited, which rooms or equipment it holds, and the agenda.
struct MeetingFieldsForm: View {
    let people: [Profile]
    let resources: [ScheduleResource]
    @Binding var attendees: Set<String>
    @Binding var rooms: Set<String>
    @Binding var agenda: String

    var body: some View {
        Section {
            NavigationLink {
                MultiPick(title: "People", items: people.map { ($0.id, $0.name, $0.role.nonEmpty) }, selection: $attendees)
            } label: {
                LabeledContent("People", value: attendees.isEmpty ? "Just you" : "\(attendees.count) invited")
            }
            if !resources.isEmpty {
                NavigationLink {
                    MultiPick(title: "Rooms and equipment", items: resources.map { ($0.id, $0.name, [$0.type?.capitalized, $0.location].compactMap { $0 }.joined(separator: " · ").nonEmpty) }, selection: $rooms)
                } label: {
                    LabeledContent("Rooms and equipment", value: rooms.isEmpty ? "None" : "\(rooms.count) booked")
                }
            }
            TextField("Agenda", text: $agenda, axis: .vertical).lineLimit(2...10)
        } header: {
            Text("Meeting")
        } footer: {
            Text("Cluster checks that people and rooms are free when you save.")
        }
    }
}

/// A searchable list of checkmarks.
struct MultiPick: View {
    let title: String
    let items: [(id: String, name: String, detail: String?)]
    @Binding var selection: Set<String>
    @State private var query = ""

    var body: some View {
        List {
            ForEach(items.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }, id: \.id) { item in
                Button {
                    if selection.contains(item.id) { selection.remove(item.id) } else { selection.insert(item.id) }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.name).foregroundStyle(.primary)
                            if let detail = item.detail { Text(detail).font(.cCaption).foregroundStyle(.secondary) }
                        }
                        Spacer()
                        if selection.contains(item.id) { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent) }
                    }
                }
            }
        }
        .searchable(text: $query)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}
