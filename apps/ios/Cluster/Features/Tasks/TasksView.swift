import SwiftUI
import UIKit

struct TaskGroup: Identifiable {
    let title: String
    let cards: [AssignedCard]
    var id: String { title }

    /// Overdue, Today, This week, Later, No date, then Done.
    static func group(_ cards: [AssignedCard], now: Date = .now, calendar: Calendar = .current) -> [TaskGroup] {
        let today = calendar.startOfDay(for: now)
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: today)!
        let week = calendar.date(byAdding: .day, value: 7, to: today)!
        var buckets: [String: [AssignedCard]] = [:]
        for card in cards {
            let key: String
            if card.done == true { key = "Done" }
            else if let due = card.dueDate {
                key = due < today ? "Overdue" : due < tomorrow ? "Today" : due < week ? "This week" : "Later"
            } else { key = "No date" }
            buckets[key, default: []].append(card)
        }
        return ["Overdue", "Today", "This week", "Later", "No date", "Done"].compactMap { title in
            guard let items = buckets[title] else { return nil }
            let sorted = items.sorted { ($0.dueDate ?? .distantFuture, $0.title) < ($1.dueDate ?? .distantFuture, $1.title) }
            return TaskGroup(title: title, cards: sorted)
        }
    }
}

struct TasksView: View {
    @Environment(AppModel.self) private var model
    @State private var showDone = false
    @State private var mode = "tasks"
    @State private var addingEvent = false
    @State private var calendarVersion = 0
    @State private var path = SplitPath()

    var body: some View {
        SplitStack(path: $path) {
            Group {
                if mode == "tasks" { taskList } else { CalendarList(version: calendarVersion) }
            }
            .navigationTitle(mode == "tasks" ? "Tasks" : "Calendar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // The switch sits in the bar: no second title, and no strip for rows to slide under.
                ToolbarItem(placement: .principal) {
                    Picker("View", selection: $mode.animation(.snappy)) {
                        Text("Tasks").tag("tasks")
                        Text("Calendar").tag("calendar")
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 220)
                }
                if mode == "calendar" {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("New event", systemImage: "plus") { addingEvent = true }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if mode == "tasks" {
                            Toggle("Show done", systemImage: "checkmark.circle", isOn: $showDone)
                            Divider()
                            Button("Hours and time off", systemImage: "clock") { path.open(.time) }
                            Button("Forms", systemImage: "doc.text") { path.open(.forms) }
                        } else {
                            Button("Add to Apple Calendar", systemImage: "calendar.badge.plus") { Task { await subscribeInCalendar() } }
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                    .accessibilityLabel("More")
                }
            }
            .sheet(isPresented: $addingEvent) { NewEventView { calendarVersion += 1 } }
            .onChange(of: model.calendarRequested, initial: true) { _, asked in if asked { model.calendarRequested = false; mode = "calendar" } }
        } placeholder: {
            // Beside the list there's room for the next two weeks.
            if mode == "tasks" { CalendarList(version: calendarVersion).navigationTitle("Calendar").navigationBarTitleDisplayMode(.inline) } else { NothingOpen(text: "No event open", symbol: "calendar") }
        }
    }

    /// Subscribes the Calendar app to your Cluster calendar feed, so events
    /// stay in sync there (and on your Mac, through iCloud).
    private func subscribeInCalendar() async {
        struct Feed: Decodable { let enabled: Bool; let webcal: String? }
        var feed = try? await model.client.get("/api/me/calendar-feed", as: Feed.self)
        if feed?.enabled != true { feed = try? await model.client.call("POST", "/api/me/calendar-feed", [String: Any](), as: Feed.self) }
        if let link = feed?.webcal, let url = URL(string: link) { await UIApplication.shared.open(url) }
    }

    private struct Work { let cards: [AssignedCard]; let forms: [AvailableForm]; let attention: [AttentionItem] }

    private func loadTasks() async throws -> Work {
        async let cards = model.client.get("/api/team/assignments?scope=mine", as: [Assignment].self)
        // Forms are optional: a server without them still shows tasks.
        async let forms = try? model.client.get("/api/forms/available", as: FormList.self)
        async let attention = Attention.load(model)
        let (assignments, formList) = try await (cards, forms)
        let due = (formList?.forms ?? []).filter(\.isToDo).sorted { ($0.dueAt ?? .distantFuture) < ($1.dueAt ?? .distantFuture) }
        return Work(cards: assignments.flatMap(\.cards), forms: due, attention: await attention)
    }

    private var taskList: some View {
        Loader(load: loadTasks) { work, _ in
            let groups = TaskGroup.group(showDone ? work.cards : work.cards.filter { $0.done != true })
            List {
                if groups.isEmpty && work.forms.isEmpty && work.attention.isEmpty { EmptyNote(text: "You're all caught up") }
                if !work.attention.isEmpty {
                    Section("Needs you") { ForEach(work.attention) { AttentionRow(item: $0) } }
                }
                if !work.forms.isEmpty {
                    Section("Forms to fill in") { ForEach(work.forms) { FormRow(form: $0) } }
                }
                ForEach(groups) { group in
                    Section(group.title) {
                        ForEach(group.cards) { card in
                            RouteLink(value: Route.card(id: card.id)) { TaskRow(card: card) }
                        }
                    }
                }
            }
        }
    }
}

/// The next two weeks: events and due cards, by day.
private struct CalendarList: View {
    @Environment(AppModel.self) private var model
    /// Bumped after adding an event: loads again in place.
    var version = 0

    private struct Entry: Identifiable {
        let id: String
        let date: Date
        let title: String
        let detail: String?
        let allDay: Bool
        let color: Color
        let cardId: String?
        var eventId: String? = nil
        var occurrence: Date? = nil
    }

    var body: some View {
        Loader(key: version, load: load) { entries, _ in
            let calendar = Calendar.current
            let days = Dictionary(grouping: entries) { calendar.startOfDay(for: $0.date) }
            List {
                if entries.isEmpty { EmptyNote(text: "Nothing in the next two weeks") }
                ForEach(days.keys.sorted(), id: \.self) { day in
                    Section(calendar.isDateInToday(day) || calendar.isDateInTomorrow(day) ? Format.due(day) : day.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())) {
                        ForEach(days[day]!.sorted { ($0.allDay ? 0 : 1, $0.date) < ($1.allDay ? 0 : 1, $1.date) }) { entry in
                            if let card = entry.cardId {
                                RouteLink(value: Route.card(id: card)) { row(entry) }
                            } else if let event = entry.eventId, let occurrence = entry.occurrence {
                                RouteLink(value: Route.calendarOccurrence(id: event, startsAt: occurrence)) { row(entry) }
                            } else if let event = entry.eventId {
                                RouteLink(value: Route.calendarEvent(id: event)) { row(entry) }
                            } else {
                                row(entry)
                            }
                        }
                    }
                }
            }
        }
    }

    private func row(_ entry: Entry) -> some View {
        HStack(spacing: 12) {
            Text(entry.allDay ? "All day" : Format.time(entry.date))
                .font(.cFootnote.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .frame(minWidth: 62, alignment: .trailing)
                .fixedSize()
            RoundedRectangle(cornerRadius: 2).fill(entry.color).frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.title).font(.cBody).lineLimit(2)
                if let detail = entry.detail { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
            }
        }
        .padding(.vertical, 2)
    }

    private func load() async throws -> [Entry] {
        let start = Calendar.current.startOfDay(for: .now)
        let end = Calendar.current.date(byAdding: .day, value: 14, to: start)!
        let api = model.client
        async let events = api.get("/api/calendar/events?start=\(ClusterDate.string(start))&end=\(ClusterDate.string(end))", as: [CalendarEvent].self)
        async let work = api.get("/api/team/assignments?scope=mine", as: [Assignment].self)
        let (calendarEvents, assignments) = try await (events, work)
        let eventEntries = calendarEvents.filter { $0.startsAt >= start && $0.startsAt < end }.map {
            Entry(id: "event-\($0.id)-\($0.startsAt.timeIntervalSince1970)", date: $0.startsAt, title: $0.title,
                  detail: [$0.location?.nonEmpty, $0.project?.name].compactMap { $0 }.joined(separator: " · ").nonEmpty,
                  allDay: $0.allDay == true, color: Color(hex: $0.color) ?? .clusterAccent, cardId: nil, eventId: $0.id, occurrence: $0.occurrenceStartsAt)
        }
        let dueEntries = assignments.flatMap(\.cards).filter { $0.done != true }.compactMap { card -> Entry? in
            guard let due = card.dueDate, due >= start, due < end else { return nil }
            return Entry(id: "card-\(card.id)", date: due, title: card.title, detail: ["Due", card.projectName].compactMap { $0 }.joined(separator: " · "),
                         allDay: true, color: Priority.color(card.priority), cardId: card.id)
        }
        return eventEntries + dueEntries
    }
}
