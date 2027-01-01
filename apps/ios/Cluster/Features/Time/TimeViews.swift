import Charts
import SwiftUI
import UIKit
import WidgetKit

/// Tracked time for a week, against the hours you're scheduled for.
struct TimeSummary: Decodable {
    struct Day: Decodable { let date: String; let minutes: Int }
    struct Slice: Decodable, Identifiable { let id: String; let name: String?; let minutes: Int }
    let trackedMinutes: Int
    let breakMinutes: Int?
    let scheduledMinutes: Int?
    let capacityMinutes: Int?
    let overtimeMinutes: Int?
    let byDay: [Day]?
    let byProject: [Slice]?
}

/// A planned stretch of time: a shift, focus time, a meeting or time off.
struct ScheduleBlock: Decodable, Identifiable {
    struct Ref: Decodable { let id: String; let name: String? }
    let id: String
    let title: String
    let description: String?
    let startsAt: Date
    let endsAt: Date
    let type: String?
    let status: String?
    let project: Ref?

    var isTimeOff: Bool { type == "time-off" || type == "unavailable" }

    var typeLabel: String {
        switch type {
        case "time-off": "Time off"
        case "unavailable": "Unavailable"
        case "meeting": "Meeting"
        case "focus": "Focus"
        case "availability": "Available"
        default: "Work"
        }
    }
}

enum Hours {
    /// "7h 30m", "45m", "0m".
    static func text(_ minutes: Int) -> String {
        let value = max(0, minutes)
        let hours = value / 60, rest = value % 60
        if hours == 0 { return "\(rest)m" }
        return rest == 0 ? "\(hours)h" : "\(hours)h \(rest)m"
    }
}

/// This week's hours, the running shift with breaks and switching, your
/// schedule for the next two weeks, and time off.
struct TimeView: View {
    @Environment(AppModel.self) private var model
    @State private var step: TimeStep?
    @State private var requestingTimeOff = false
    @State private var editingBlock: ScheduleBlock?
    @State private var addingBlock = false

    private struct Snapshot {
        let active: TimeEntry?
        let summary: TimeSummary?
        let entries: [TimeEntry]
        let blocks: [ScheduleBlock]
        let weekStart: Date
    }

    var body: some View {
        Loader(load: load) { snapshot, reload in
            List {
                Section {
                    TimeClockRow(active: snapshot.active, reload: reload)
                    if let active = snapshot.active {
                        if let running = active.activeBreak {
                            LabeledContent {
                                Text(timerInterval: running.startedAt...Date.distantFuture, countsDown: false).monospacedDigit()
                            } label: {
                                Label("On a break", systemImage: "cup.and.saucer")
                            }
                            Button("End break", systemImage: "play.fill") { step = .endBreak }
                        } else {
                            Button("Start a break", systemImage: "pause.fill") { step = .startBreak }
                        }
                        Button("Switch to other work", systemImage: "arrow.left.arrow.right") { step = .switchWork }
                        if let minutes = active.breakMinutes, minutes > 0 {
                            LabeledContent("Breaks this shift", value: Hours.text(minutes))
                        }
                    }
                }
                if let summary = snapshot.summary {
                    weekSection(summary, weekStart: snapshot.weekStart)
                    let projects = (summary.byProject ?? []).filter { $0.minutes > 0 }
                    if !projects.isEmpty {
                        Section("By project") {
                            ForEach(projects) { slice in
                                LabeledContent(slice.name ?? "Project", value: Hours.text(slice.minutes))
                            }
                        }
                    }
                }
                Section("Schedule") {
                    if snapshot.blocks.isEmpty { EmptyNote(text: "Nothing scheduled in the next two weeks") }
                    ForEach(snapshot.blocks) { block in
                        Button { editingBlock = block } label: { ScheduleBlockRow(block: block) }.tint(.primary)
                    }
                    Button("Add to your schedule", systemImage: "plus") { addingBlock = true }
                }
                Section("Entries this week") {
                    let finished = snapshot.entries.filter { $0.endedAt != nil }
                    if finished.isEmpty { EmptyNote(text: "No finished shifts this week") }
                    ForEach(finished) { TimeEntryRow(entry: $0) }
                }
            }
            .sheet(item: $step) { step in
                TimeStepSheet(step: step, active: snapshot.active) { await reload() }
                    .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $requestingTimeOff) {
                TimeOffSheet { await reload() }
            }
            .sheet(item: $editingBlock) { block in ScheduleBlockEditor(blockId: block.id) { await reload() } }
            .sheet(isPresented: $addingBlock) { ScheduleBlockEditor { await reload() } }
        }
        .navigationTitle("Time")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { requestingTimeOff = true } label: { Image(systemName: "airplane") }
                    .accessibilityLabel("Request time off")
            }
        }
    }

    @ViewBuilder
    private func weekSection(_ summary: TimeSummary, weekStart: Date) -> some View {
        Section {
            let capacity = summary.capacityMinutes ?? 0
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline) {
                    Text(Hours.text(summary.trackedMinutes)).font(Brand.font(28, .bold, relativeTo: .title))
                    if capacity > 0 {
                        Text("of \(Hours.text(capacity))").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if let overtime = summary.overtimeMinutes, overtime > 0 {
                        Pill(text: "\(Hours.text(overtime)) over", color: .orange)
                    }
                }
                if capacity > 0 {
                    ProgressView(value: Double(min(summary.trackedMinutes, capacity)), total: Double(capacity))
                        .tint(.clusterAccent)
                }
            }
            .padding(.vertical, 4)
            let days = Self.days(summary.byDay ?? [], weekStart: weekStart)
            Chart(days) { day in
                BarMark(x: .value("Day", day.date, unit: .day), y: .value("Hours", Double(day.minutes) / 60))
                    .foregroundStyle(Color.clusterAccent.gradient)
                    .cornerRadius(4)
            }
            .chartXAxis { AxisMarks(values: .stride(by: .day)) { _ in AxisValueLabel(format: .dateTime.weekday(.narrow)) } }
            .chartYAxis { AxisMarks(position: .leading) }
            .frame(height: 120)
            .accessibilityLabel("Hours per day this week")
            if let scheduled = summary.scheduledMinutes, scheduled > 0 {
                LabeledContent("Scheduled", value: Hours.text(scheduled))
            }
            if let breaks = summary.breakMinutes, breaks > 0 {
                LabeledContent("Breaks", value: Hours.text(breaks))
            }
        } header: {
            Text("This week")
        }
    }

    /// One bar for each day of the week, empty days included.
    private struct DayBar: Identifiable {
        let date: Date
        let minutes: Int
        var id: Date { date }
    }

    private static func days(_ byDay: [TimeSummary.Day], weekStart: Date) -> [DayBar] {
        let calendar = Calendar.current
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        var minutes: [Date: Int] = [:]
        for day in byDay {
            guard let date = formatter.date(from: String(day.date.prefix(10))) else { continue }
            minutes[calendar.startOfDay(for: date), default: 0] += day.minutes
        }
        return (0..<7).compactMap { offset in
            guard let date = calendar.date(byAdding: .day, value: offset, to: weekStart) else { return nil }
            return DayBar(date: date, minutes: minutes[calendar.startOfDay(for: date)] ?? 0)
        }
    }

    private func load() async throws -> Snapshot {
        let api = model.client
        let calendar = Calendar.current
        let weekStart = calendar.dateInterval(of: .weekOfYear, for: .now)?.start ?? calendar.startOfDay(for: .now)
        let weekEnd = calendar.date(byAdding: .day, value: 7, to: weekStart) ?? weekStart
        let today = calendar.startOfDay(for: .now)
        let horizon = calendar.date(byAdding: .day, value: 14, to: today) ?? today
        let me = model.user?.id ?? ""
        let range = "start=\(Self.query(weekStart))&end=\(Self.query(weekEnd))&userId=\(me)"
        async let active = api.get("/api/time/active", as: ActiveTime.self)
        async let summary = try? api.get("/api/time/summary?\(range)", as: TimeSummary.self)
        async let entries = try? api.get("/api/time/entries?\(range)", as: [TimeEntry].self)
        async let blocks = try? api.get("/api/schedule/blocks?start=\(Self.query(today))&end=\(Self.query(horizon))&userId=\(me)", as: [ScheduleBlock].self)
        let now = try await active
        await LiveTimer.sync(now.active)
        return Snapshot(active: now.active, summary: await summary, entries: await entries ?? [],
                        blocks: (await blocks ?? []).filter { $0.status != "cancelled" }.sorted { $0.startsAt < $1.startsAt },
                        weekStart: weekStart)
    }

    static func query(_ date: Date) -> String {
        ClusterDate.string(date).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ClusterDate.string(date)
    }
}

struct ScheduleBlockRow: View {
    let block: ScheduleBlock

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .trailing, spacing: 2) {
                Text(Format.shortDay(block.startsAt)).font(.cFootnote.weight(.semibold))
                Text(Format.time(block.startsAt)).font(.cCaption).monospacedDigit().foregroundStyle(.secondary)
            }
            .frame(minWidth: 62, alignment: .trailing)
            .fixedSize()
            RoundedRectangle(cornerRadius: 2).fill(block.isTimeOff ? Color.orange : Color.clusterAccent).frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(block.title).font(.cBody).lineLimit(2)
                Text([block.typeLabel, "Until \(Format.time(block.endsAt))", block.project?.name]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer(minLength: 0)
            if block.status == "tentative" { Pill(text: "Tentative", color: .secondary) }
        }
        .padding(.vertical, 2)
    }
}

private struct TimeEntryRow: View {
    let entry: TimeEntry

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.card?.title ?? entry.title ?? "Work session").font(.cBody).lineLimit(2)
                let span = entry.endedAt.map { "\(Format.time(entry.startedAt)) to \(Format.time($0))" } ?? Format.time(entry.startedAt)
                Text([Format.due(entry.startedAt), span, entry.project?.name].compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer(minLength: 8)
            Text(Hours.text(minutes)).font(.cFootnote).monospacedDigit()
        }
    }

    private var minutes: Int {
        if let computed = entry.computedDurationMinutes { return computed }
        let end = entry.endedAt ?? .now
        return Int(end.timeIntervalSince(entry.startedAt) / 60)
    }
}

enum TimeStep: String, Identifiable {
    case startBreak, endBreak, switchWork
    var id: String { rawValue }

    var title: String {
        switch self {
        case .startBreak: "Start a break"
        case .endBreak: "End break"
        case .switchWork: "Switch work"
        }
    }

    var purpose: String {
        switch self {
        case .startBreak: "start_break"
        case .endBreak: "end_break"
        case .switchWork: "switch_clock"
        }
    }

    var path: String {
        switch self {
        case .startBreak: "/api/time/breaks/start"
        case .endBreak: "/api/time/breaks/stop"
        case .switchWork: "/api/time/switch"
        }
    }
}

/// Breaks and switching work, confirmed with the PIN or Face ID like clocking in.
private struct TimeStepSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let step: TimeStep
    let active: TimeEntry?
    let done: () async -> Void

    @State private var breakType = "unpaid"
    @State private var title = ""
    @State private var projectId = ""
    @State private var projects: [Project] = []
    @State private var pin = ""
    @State private var usePin = true
    @State private var busy = false
    @State private var error: String?
    @FocusState private var pinFocused: Bool

    private static let breakTypes = [("unpaid", "Unpaid"), ("paid", "Paid"), ("meal", "Meal"), ("personal", "Personal")]

    var body: some View {
        NavigationStack {
            Form {
                switch step {
                case .startBreak:
                    Section {
                        Picker("Kind", selection: $breakType) {
                            ForEach(Self.breakTypes, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                case .endBreak:
                    if let running = active?.activeBreak {
                        Section {
                            LabeledContent("Break") {
                                Text(timerInterval: running.startedAt...Date.distantFuture, countsDown: false).monospacedDigit()
                            }
                        }
                    }
                case .switchWork:
                    Section {
                        TextField("What are you working on now?", text: $title)
                        Picker("Project", selection: $projectId) {
                            Text("None").tag("")
                            ForEach(projects) { Text($0.name).tag($0.id) }
                        }
                    } footer: {
                        Text("Ends the current shift entry and starts a new one now.")
                    }
                }
                if usePin {
                    Section {
                        SecureField("PIN", text: $pin)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .focused($pinFocused)
                    } footer: {
                        if let error { Text(error).foregroundStyle(.red) } else { Text("Your Cluster PIN confirms it's you.") }
                    }
                } else {
                    Section {
                        Button("Use PIN instead") { usePin = true; pinFocused = true }
                    } footer: {
                        if let error { Text(error).foregroundStyle(.red) } else { Text("\(FaceUnlock.name) confirms it's you.") }
                    }
                }
            }
            .navigationTitle(step.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(step == .switchWork ? "Switch" : step == .startBreak ? "Start" : "End", action: submit)
                            .disabled((usePin && pin.isEmpty) || (step == .switchWork && title.nonEmpty == nil))
                    }
                }
            }
            .task {
                usePin = !FaceUnlock.isOn(model.api)
                pinFocused = usePin
                if step == .switchWork {
                    projects = ((try? await model.client.get("/api/projects", as: [Project].self)) ?? [])
                        .filter { $0.archived != true }
                        .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
                }
            }
        }
    }

    private func submit() {
        busy = true
        error = nil
        Task {
            do {
                let credential: String
                if usePin {
                    credential = pin
                } else {
                    do {
                        credential = try await FaceUnlock.proof(model.client, purpose: step.purpose, reason: step.title)
                    } catch FaceUnlock.Failure.cancelled {
                        busy = false
                        return
                    }
                }
                var body: [String: Any] = ["pin": credential]
                switch step {
                case .startBreak:
                    body["type"] = breakType
                case .endBreak:
                    break
                case .switchWork:
                    body["title"] = title.nonEmpty ?? "Work session"
                    body["timezone"] = TimeZone.current.identifier
                    if !projectId.isEmpty { body["projectId"] = projectId }
                }
                try await model.client.call("POST", step.path, body)
                let now = try? await model.client.get("/api/time/active", as: ActiveTime.self)
                await LiveTimer.sync(now?.active)
                WidgetCenter.shared.reloadAllTimelines()
                model.clockChanged += 1
                await done()
                dismiss()
            } catch {
                self.error = error.localizedDescription
                pin = ""
                if !usePin { usePin = true; pinFocused = true }
            }
            busy = false
        }
    }
}

/// Asks for time off. The studio may need to approve it first.
struct TimeOffSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let done: () async -> Void

    @State private var title = "Time off"
    @State private var allDay = true
    @State private var starts = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: .now)) ?? .now
    @State private var ends = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: .now)) ?? .now
    @State private var note = ""
    @State private var busy = false
    @State private var error: String?
    @State private var sentForApproval = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Reason", text: $title)
                }
                Section {
                    Toggle("All day", isOn: $allDay.animation())
                    DatePicker("Starts", selection: $starts, displayedComponents: allDay ? .date : [.date, .hourAndMinute])
                    DatePicker("Ends", selection: $ends, in: starts..., displayedComponents: allDay ? .date : [.date, .hourAndMinute])
                } footer: {
                    Text("Up to 7 days in one request.")
                }
                Section { TextField("Note", text: $note, axis: .vertical).lineLimit(2...6) }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("Request time off")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Sending…" : "Send") { Task { await send() } }
                        .disabled(title.nonEmpty == nil || busy)
                }
            }
            .onChange(of: starts) { _, new in if ends < new { ends = new } }
            .alert("Request sent", isPresented: $sentForApproval) {
                Button("OK") { dismiss() }
            } message: {
                Text("An admin needs to approve it before it shows on your schedule.")
            }
        }
    }

    private func send() async {
        guard let reason = title.nonEmpty else { return }
        let calendar = Calendar.current
        let start = allDay ? calendar.startOfDay(for: starts) : starts
        let end = allDay ? (calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: ends)) ?? ends) : ends
        guard end > start else { error = "The end has to be after the start."; return }
        guard end.timeIntervalSince(start) <= 7 * 24 * 3600 else { error = "Ask for 7 days or fewer at a time."; return }
        busy = true
        defer { busy = false }
        struct Result: Decodable { let id: String?; let pendingApproval: Bool? }
        var body: [String: Any] = [
            "title": reason, "type": "time-off", "projectId": NSNull(),
            "startsAt": ClusterDate.string(start), "endsAt": ClusterDate.string(end),
            "timezone": TimeZone.current.identifier,
        ]
        if let me = model.user?.id { body["userId"] = me }
        if let text = note.nonEmpty { body["description"] = text }
        do {
            let result = try await model.client.call("POST", "/api/schedule/blocks", body, as: Result.self)
            await done()
            if result.id == nil && result.pendingApproval == true { sentForApproval = true } else { dismiss() }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
