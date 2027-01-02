import SwiftUI
import UIKit
import WidgetKit

/// Clock in and out from Home. Clocking in starts a Live Activity with a
/// running timer; Face ID or the PIN confirms it either way.
struct TimeClockRow: View {
    @Environment(AppModel.self) private var model
    let active: TimeEntry?
    let reload: () async -> Void
    @State private var clockingIn = false
    @State private var busy = false
    @State private var error: String?

    private var canConfirm: Bool { model.user?.pinConfigured != false || FaceUnlock.isOn(model.api) }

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
                        .font(.cSubhead.weight(.semibold)).monospacedDigit().foregroundStyle(Color.clusterAccent)
                } else if !canConfirm {
                    Text("Time tracking").font(.cHeadline)
                    Text("Set a PIN in Me to clock in.").font(.cCaption).foregroundStyle(.secondary)
                } else {
                    Text("Not clocked in").font(.cHeadline)
                    Text("Track time from your phone").font(.cCaption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            if active != nil || canConfirm {
                Button(active == nil ? "Clock in" : "Clock out", action: clock)
                    .font(.cSubhead.weight(.semibold))
                    .glassButton(prominent: active == nil)
                    .disabled(busy)
            }
        }
        .padding(.vertical, 2)
        .sheet(isPresented: $clockingIn) { ClockInSheet(done: reload).presentationDetents([.medium, .large]) }
        .alert("Couldn't clock out", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) { Button("OK") {} } message: { Text(error ?? "") }
        // Siri, a control or a widget asked to clock in or out.
        .onChange(of: model.clockRequested, initial: true) { _, asked in
            if asked { model.clockRequested = false; clock() }
        }
        .onChange(of: model.clockChanged) { Task { await reload() } }
    }

    private func clock() {
        guard active != nil else { clockingIn = true; return }
        busy = true
        Task {
            do {
                let credential = try await Identity.credential(model.client, purpose: "clock_out", title: "Clock out")
                try await model.client.call("POST", "/api/time/stop", ["pin": credential])
                await LiveTimer.sync(nil)
                WidgetCenter.shared.reloadAllTimelines()
                await reload()
            } catch {
                if !Identity.wasCancelled(error) { self.error = error.localizedDescription }
            }
            busy = false
        }
    }
}

private struct ClockInSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let done: () async -> Void

    @State private var title = "Work session"
    @State private var projectId = ""
    @State private var projects: [Project] = []
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What are you working on?", text: $title)
                    Picker("Project", selection: $projectId) {
                        Text("None").tag("")
                        ForEach(projects) { Text($0.name).tag($0.id) }
                    }
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Clock in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Start", action: submit) }
                }
            }
            .task {
                projects = ((try? await model.client.get("/api/projects", as: [Project].self)) ?? [])
                    .filter { $0.archived != true }
                    .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
            }
        }
    }

    private func submit() {
        busy = true
        error = nil
        Task {
            do {
                let credential = try await Identity.credential(model.client, purpose: "clock_in", title: "Clock in")
                var body: [String: Any] = ["title": title.nonEmpty ?? "Work session", "pin": credential, "timezone": TimeZone.current.identifier]
                if !projectId.isEmpty { body["projectId"] = projectId }
                try await model.client.call("POST", "/api/time/start", body)
                let now = try? await model.client.get("/api/time/active", as: ActiveTime.self)
                await LiveTimer.sync(now?.active)
                WidgetCenter.shared.reloadAllTimelines()
                await done()
                dismiss()
            } catch {
                if !Identity.wasCancelled(error) { self.error = error.localizedDescription }
            }
            busy = false
        }
    }
}
