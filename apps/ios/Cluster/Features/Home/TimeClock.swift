import SwiftUI
import WidgetKit

/// Clock in and out from Home. Clocking in starts a Live Activity with a
/// running timer; the server asks for the user's PIN either way.
struct TimeClockRow: View {
    @Environment(AppModel.self) private var model
    let active: TimeEntry?
    let reload: () async -> Void
    @State private var action: TimeAction?

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "timer")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(active == nil ? Color.secondary : Color.clusterAccent)
                .frame(width: 36, height: 36)
                .background((active == nil ? Color.secondary : Color.clusterAccent).opacity(0.14), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                if let active {
                    Text(active.card?.title ?? active.title ?? "Work session").font(.cHeadline).lineLimit(1)
                    Text(timerInterval: active.startedAt...Date.distantFuture, countsDown: false)
                        .font(Brand.font(13, .semibold)).monospacedDigit().foregroundStyle(Color.clusterAccent)
                } else if model.user?.pinConfigured == false {
                    Text("Time tracking").font(.cHeadline)
                    Text("Set a PIN in Cluster on the web to clock in here.").font(.cCaption).foregroundStyle(.secondary)
                } else {
                    Text("Not clocked in").font(.cHeadline)
                    Text("Track time from your phone").font(.cCaption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            if active != nil || model.user?.pinConfigured != false {
                Button(active == nil ? "Clock in" : "Clock out") { action = active == nil ? .clockIn : .clockOut }
                    .font(Brand.font(14, .bold))
                    .glassButton(prominent: active == nil)
                    .controlSize(.small)
            }
        }
        .padding(.vertical, 2)
        .sheet(item: $action) { action in
            TimeClockSheet(action: action, active: active, done: reload)
                .presentationDetents([.medium, .large])
        }
    }
}

enum TimeAction: String, Identifiable {
    case clockIn, clockOut
    var id: String { rawValue }
}

private struct TimeClockSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let action: TimeAction
    let active: TimeEntry?
    let done: () async -> Void

    @State private var title = "Work session"
    @State private var projectId = ""
    @State private var projects: [Project] = []
    @State private var pin = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var pinFocused: Bool

    var body: some View {
        NavigationStack {
            Form {
                if action == .clockIn {
                    Section {
                        TextField("What are you working on?", text: $title)
                        Picker("Project", selection: $projectId) {
                            Text("None").tag("")
                            ForEach(projects) { Text($0.name).tag($0.id) }
                        }
                    }
                } else if let active {
                    Section {
                        LabeledContent("Working on", value: active.card?.title ?? active.title ?? "Work session")
                        LabeledContent("Time") {
                            Text(timerInterval: active.startedAt...Date.distantFuture, countsDown: false).monospacedDigit()
                        }
                    }
                }
                Section {
                    SecureField("PIN", text: $pin)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .focused($pinFocused)
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) } else { Text("Your Cluster PIN confirms it's you.") }
                }
            }
            .navigationTitle(action == .clockIn ? "Clock in" : "Clock out")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button(action == .clockIn ? "Start" : "Stop", action: submit).disabled(pin.isEmpty) }
                }
            }
            .task {
                pinFocused = true
                if action == .clockIn {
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
                if action == .clockIn {
                    var body: [String: Any] = ["title": title.nonEmpty ?? "Work session", "pin": pin, "timezone": TimeZone.current.identifier]
                    if !projectId.isEmpty { body["projectId"] = projectId }
                    try await model.client.call("POST", "/api/time/start", body)
                } else {
                    try await model.client.call("POST", "/api/time/stop", ["pin": pin])
                }
                let now = try? await model.client.get("/api/time/active", as: ActiveTime.self)
                await LiveTimer.sync(now?.active)
                WidgetCenter.shared.reloadAllTimelines()
                await done()
                dismiss()
            } catch {
                self.error = error.localizedDescription
                pin = ""
            }
            busy = false
        }
    }
}
