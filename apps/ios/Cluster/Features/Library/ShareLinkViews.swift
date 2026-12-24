import SwiftUI
import UIKit

private struct SharingState: Decodable {
    struct Item: Decodable { let id: String; let title: String; let type: String }
    struct Share: Decodable {
        struct Guest: Decodable, Identifiable { let id: String; let email: String; let role: String; let lastSeenAt: Date? }
        let url: String
        let linkRole: String?
        let allowDownload: Bool
        let allowUpload: Bool
        let hasPassword: Bool
        let expiresAt: Date?
        let openCount: Int?
        let lastOpenedAt: Date?
        let guests: [Guest]
    }
    let item: Item
    let mailReady: Bool?
    let share: Share?
}

/// Share a Library item with people outside the studio: a link, who can open it, and for how long.
struct ShareLinkSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let itemId: String
    let title: String

    @State private var state: SharingState?
    @State private var loadError: String?
    @State private var error: String?
    @State private var busy = false
    @State private var password = ""
    @State private var settingPassword = false
    @State private var inviteEmail = ""
    @State private var inviteRole = "view"
    @State private var confirmingStop = false
    @State private var copied = false

    private var path: String { "/api/library/\(itemId)/sharing" }

    var body: some View {
        NavigationStack {
            Group {
                if let state {
                    form(state)
                } else if let loadError {
                    ContentUnavailableView("Can't share this", systemImage: "link.badge.plus", description: Text(loadError))
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("Share \(title)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { await load() }
        }
    }

    @ViewBuilder
    private func form(_ state: SharingState) -> some View {
        Form {
            if let share = state.share {
                Section {
                    Text(share.url).font(.cCaption).foregroundStyle(.secondary).lineLimit(2).textSelection(.enabled)
                    Button(copied ? "Copied" : "Copy link", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = share.url
                        copied = true
                    }
                    if let url = URL(string: share.url) {
                        ShareLink(item: url) { Label("Send link", systemImage: "square.and.arrow.up") }
                    }
                } footer: {
                    if let opened = share.openCount, opened > 0 {
                        Text("Opened \(opened) time\(opened == 1 ? "" : "s")" + (share.lastOpenedAt.map { ", last \(Format.relative($0))" } ?? "") + ".")
                    }
                }
                Section("Who can open it") {
                    Picker("Link", selection: Binding(get: { share.linkRole == nil ? "people" : "anyone" }, set: { choice in
                        Task { await save(["linkRole": choice == "anyone" ? "view" : NSNull()]) }
                    })) {
                        Text("Only people added").tag("people")
                        Text("Anyone with the link").tag("anyone")
                    }
                    if let role = share.linkRole {
                        Picker("Link access", selection: Binding(get: { role }, set: { next in Task { await save(["linkRole": next]) } })) {
                            ForEach(Self.roles(state.item.type), id: \.self) { Text(Self.roleLabel($0)).tag($0) }
                        }
                    }
                    Toggle("Allow downloads", isOn: Binding(get: { share.allowDownload }, set: { on in Task { await save(["allowDownload": on]) } }))
                    if state.item.type == "folder" {
                        Toggle("Allow uploads", isOn: Binding(get: { share.allowUpload }, set: { on in Task { await save(["allowUpload": on]) } }))
                    }
                }
                Section("Protection") {
                    if share.hasPassword {
                        LabeledContent("Password", value: "Set")
                        Button("Change password") { settingPassword = true }
                        Button("Remove password", role: .destructive) { Task { await save(["password": NSNull()]) } }
                    } else {
                        Button("Add a password") { settingPassword = true }
                    }
                    if let ends = share.expiresAt {
                        DatePicker("Ends", selection: Binding(get: { ends }, set: { date in Task { await save(["expiresAt": Delivery.iso(date)]) } }),
                                   in: Date.now.addingTimeInterval(3600)..., displayedComponents: .date)
                        Button("Keep it open") { Task { await save(["expiresAt": NSNull()]) } }
                    } else {
                        Button("Set an end date") { Task { await save(["expiresAt": Delivery.iso(.now.addingTimeInterval(7 * 86_400))]) } }
                    }
                }
                Section {
                    ForEach(share.guests) { guest in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(guest.email).font(.cBody)
                                Text(Self.roleLabel(guest.role) + (guest.lastSeenAt.map { " · seen \(Format.relative($0))" } ?? "")).font(.cCaption).foregroundStyle(.secondary)
                            }
                        }
                        .swipeActions {
                            Button("Remove", role: .destructive) { Task { await removeGuest(guest.id) } }
                        }
                    }
                    if state.mailReady == true {
                        TextField("name@example.com", text: $inviteEmail)
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Picker("Access", selection: $inviteRole) {
                            ForEach(Self.roles(state.item.type), id: \.self) { Text(Self.roleLabel($0)).tag($0) }
                        }
                        Button("Add person") { Task { await invite() } }.disabled(inviteEmail.nonEmpty == nil)
                    }
                } header: {
                    Text("People")
                } footer: {
                    Text(state.mailReady == true ? "People you add get a code by email to open it." : "Adding people needs mail set up on the server.")
                }
                Section {
                    Button("Stop sharing", role: .destructive) { confirmingStop = true }
                }
            } else {
                Section {
                    Button("Make a link", systemImage: "link") { Task { await save(["linkRole": "view"]) } }
                } footer: {
                    Text("Anyone with the link can view \(title). You can limit it, add a password or an end date after.")
                }
            }
            if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
        }
        .disabled(busy)
        .alert("Password for the link", isPresented: $settingPassword) {
            SecureField("At least 4 characters", text: $password)
            Button("Cancel", role: .cancel) { password = "" }
            Button("Save") { Task { await save(["password": password]); password = "" } }
        } message: {
            Text("People who already opened the link are asked again.")
        }
        .confirmationDialog("Stop sharing \(title)?", isPresented: $confirmingStop, titleVisibility: .visible) {
            Button("Stop sharing", role: .destructive) { Task { await stop() } }
        } message: {
            Text("The link stops working and everyone added loses access.")
        }
    }

    static func roles(_ type: String) -> [String] { type == "note" || type == "folder" ? ["view", "comment", "edit"] : ["view", "comment"] }
    static func roleLabel(_ role: String) -> String {
        switch role {
        case "edit": "Can edit"
        case "comment": "Can comment"
        default: "Can view"
        }
    }

    private func load() async {
        do { state = try await model.client.get(path, as: SharingState.self) } catch { loadError = error.localizedDescription }
    }

    private func save(_ body: [String: Any]) async {
        await run { state = try await model.client.call("PUT", path, body, as: SharingState.self) }
    }

    private func invite() async {
        await run {
            state = try await model.client.call("POST", path + "/people", ["emails": [inviteEmail.trimmingCharacters(in: .whitespaces).lowercased()], "role": inviteRole], as: SharingState.self)
            inviteEmail = ""
        }
    }

    private func removeGuest(_ id: String) async {
        await run {
            try await model.client.call("DELETE", path + "/people/\(id)")
            await load()
        }
    }

    private func stop() async {
        await run {
            try await model.client.call("DELETE", path)
            await load()
        }
    }

    private func run(_ action: () async throws -> Void) async {
        busy = true
        error = nil
        defer { busy = false }
        do { try await action() } catch { self.error = error.localizedDescription }
    }
}
