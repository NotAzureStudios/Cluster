import SwiftUI
import UIKit

struct MeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingSignOut = false
    @State private var faceOn = false
    @State private var faceError: String?
    @State private var appearOffline = false
    @State private var presenceError: String?

    var body: some View {
        NavigationStack {
            List {
                if let user = model.user {
                    Section {
                        ProfileBanner(name: user.name, avatar: user.avatarUrl, banner: user.profileBanner, accent: user.personalAccentColor,
                                      username: user.username, role: [user.title, user.department, user.pronouns].compactMap { $0?.nonEmpty }.joined(separator: " · "),
                                      bio: user.profileBio, status: user.statusMessage)
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    }
                }
                Section("Presence") {
                    ForEach(StatusEditor.options, id: \.0) { option in
                        Button { Task { await setAvailability(option.0) } } label: {
                            HStack {
                                Circle().fill(option.2).frame(width: 10, height: 10)
                                Text(option.1).foregroundStyle(.primary)
                                Spacer()
                                if (model.user?.status ?? "available") == option.0 {
                                    Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent).fontWeight(.semibold)
                                }
                            }
                        }
                        .tint(.primary)
                    }
                    Toggle(isOn: Binding(get: { appearOffline }, set: { on in Task { await setVisibility(offline: on) } })) {
                        Label("Appear offline", systemImage: appearOffline ? "icloud.slash" : "icloud")
                    }
                    NavigationLink { StatusEditor() } label: {
                        LabeledContent {
                            Text(model.user?.statusMessage?.nonEmpty ?? "None").lineLimit(1)
                        } label: {
                            Label("Status message", systemImage: "text.bubble")
                        }
                    }
                }
                Section("Account") {
                    if let me = model.user?.id {
                        RouteLink(value: Route.person(id: me)) { Label("My profile", systemImage: "person.crop.circle") }
                    }
                    NavigationLink { ProfileEditor() } label: { Label("Edit profile", systemImage: "pencil") }
                    RouteLink(value: Route.myRecords) { Label("My records", systemImage: "person.text.rectangle") }
                    RouteLink(value: Route.policies) { Label("Policies", systemImage: "checkmark.seal") }
                    RouteLink(value: Route.downloads) { Label("Downloads", systemImage: "arrow.down.circle") }
                    RouteLink(value: Route.people) { Label("People", systemImage: "person.2") }
                    if model.user?.isAdmin == true {
                        RouteLink(value: Route.userAdmin) { Label("User administration", systemImage: "person.badge.key") }
                        RouteLink(value: Route.approvals) { Label("Approvals", systemImage: "checkmark.circle") }
                        RouteLink(value: Route.server) { Label("Server", systemImage: "server.rack") }
                    }
                }
                Section {
                    NavigationLink { NotificationSettingsView() } label: { Label("Notifications", systemImage: "bell.badge") }
                    NavigationLink { ChatPrivacyView() } label: { Label("Chat privacy", systemImage: "hand.raised") }
                    RouteLink(value: Route.sessions) { Label("Sign-ins", systemImage: "lock.laptopcomputer") }
                    Button { Task { await choosePIN() } } label: {
                        Label(model.user?.pinConfigured == false ? "Set a PIN" : "Change PIN", systemImage: "circle.grid.3x3").foregroundStyle(.primary)
                    }
                    if FaceUnlock.available {
                        Toggle(isOn: Binding(get: { faceOn }, set: { on in
                            if on { Task { await turnOnFace() } } else { Task { await FaceUnlock.disable(model.client); faceOn = false } }
                        })) {
                            Label("Use \(FaceUnlock.name)", systemImage: FaceUnlock.symbol)
                        }
                    }
                } header: {
                    Text("Settings")
                } footer: {
                    if let faceError { Text(faceError).foregroundStyle(.red) }
                    else if let presenceError { Text(presenceError).foregroundStyle(.red) }
                }
                Section("Server") {
                    LabeledContent("Connected to", value: model.serverHost)
                    if let url = model.api?.baseURL {
                        Link(destination: url) { Label("Open Cluster in Safari", systemImage: "safari") }
                    }
                    Button { Task { await model.switchServer() } } label: {
                        Label("Switch server", systemImage: "arrow.left.arrow.right")
                    }
                }
                Section {
                    Button("Sign out", role: .destructive) { confirmingSignOut = true }
                } footer: {
                    Text("Cluster for iOS \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 12)
                }
            }
            .clusterScreen()
            .navigationTitle("Me")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            // Fresh on open; pulling down a sheet closes it, so no pull to refresh.
            .task { await model.refreshUser() }
            .confirmationDialog("Sign out of \(model.serverHost)?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await model.signOut() } }
            }
            .onAppear { faceOn = FaceUnlock.isOn(model.api) }
            .task {
                struct Presence: Decodable { struct Body: Decodable { let connectionVisibility: String? }; let presence: Body }
                let current = try? await model.client.get("/api/me/presence", as: Presence.self)
                appearOffline = current?.presence.connectionVisibility == "invisible"
            }
            .clusterRoutes()
        }
    }
}

extension MeView {
    fileprivate func choosePIN() async {
        faceError = nil
        do {
            try await Identity.choosePIN(model.client, changing: model.user?.pinConfigured != false)
            await model.refreshUser()
        } catch { if !Identity.wasCancelled(error) { faceError = error.localizedDescription } }
    }

    /// For signing in, clocking in and anything else that would ask for the PIN.
    fileprivate func turnOnFace() async {
        faceError = nil
        do { try await Identity.turnOnFace(model.client, pinSet: model.user?.pinConfigured != false) }
        catch { if !Identity.wasCancelled(error) { faceError = error.localizedDescription } }
        faceOn = FaceUnlock.isOn(model.api)
    }

    /// Presence changes save at once, like the web's account menu.
    fileprivate func setAvailability(_ availability: String) async {
        presenceError = nil
        do {
            try await model.client.call("PATCH", "/api/me/presence", ["availability": availability])
            await model.refreshUser()
        } catch {
            presenceError = error.localizedDescription
        }
    }

    fileprivate func setVisibility(offline: Bool) async {
        presenceError = nil
        let before = appearOffline
        appearOffline = offline
        do {
            try await model.client.call("PATCH", "/api/me/presence", ["connectionVisibility": offline ? "invisible" : "visible"])
            await model.refreshUser()
        } catch {
            appearOffline = before
            presenceError = error.localizedDescription
        }
    }
}
