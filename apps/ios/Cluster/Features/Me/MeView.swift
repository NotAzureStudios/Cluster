import SwiftUI
import UIKit

struct MeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingSignOut = false
    @State private var faceOn = false
    @State private var enrolling = false
    @State private var enrollPin = ""
    @State private var faceError: String?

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
                Section {
                    NavigationLink { StatusEditor() } label: {
                        LabeledContent {
                            Text(model.user?.statusMessage?.nonEmpty ?? StatusEditor.options.first { $0.0 == model.user?.status }?.1 ?? "Available").lineLimit(1)
                        } label: {
                            Label {
                                Text("Status")
                            } icon: {
                                Image(systemName: "circle.fill").foregroundStyle(StatusEditor.options.first { $0.0 == model.user?.status }?.2 ?? .green)
                            }
                        }
                    }
                    NavigationLink { ProfileEditor() } label: { Label("Profile", systemImage: "person.crop.circle") }
                    NavigationLink { NotificationSettingsView() } label: { Label("Notifications", systemImage: "bell.badge") }
                    NavigationLink { ChatPrivacyView() } label: { Label("Chat privacy", systemImage: "hand.raised") }
                    if FaceUnlock.available {
                        Toggle(isOn: Binding(get: { faceOn }, set: { on in
                            if on { faceError = nil; enrolling = true } else { Task { await FaceUnlock.disable(model.client); faceOn = false } }
                        })) {
                            Label("\(FaceUnlock.name) instead of PIN", systemImage: FaceUnlock.name == "Touch ID" ? "touchid" : "faceid")
                        }
                    }
                } footer: {
                    if let faceError { Text(faceError).foregroundStyle(.red) }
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
            .refreshable { await model.refreshUser() }
            .confirmationDialog("Sign out of \(model.serverHost)?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await model.signOut() } }
            }
            .onAppear { faceOn = FaceUnlock.isOn(model.api) }
            .alert("Turn on \(FaceUnlock.name)", isPresented: $enrolling) {
                SecureField("PIN", text: $enrollPin).keyboardType(.numberPad)
                Button("Cancel", role: .cancel) { enrollPin = "" }
                Button("Turn on") {
                    let pin = enrollPin
                    enrollPin = ""
                    Task {
                        do { try await FaceUnlock.enable(model.client, pin: pin, deviceName: UIDevice.current.name); faceOn = true }
                        catch { faceError = error.localizedDescription }
                    }
                }
            } message: {
                Text("Enter your PIN once. After that \(FaceUnlock.name) confirms clocking in and out, showing licence keys and closing projects.")
            }
        }
    }
}
