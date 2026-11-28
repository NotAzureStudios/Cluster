import SwiftUI

struct MeView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmingSignOut = false

    var body: some View {
        NavigationStack {
            List {
                if let user = model.user {
                    Section {
                        HStack(spacing: 14) {
                            Avatar(name: user.name, url: user.avatarUrl, accent: user.personalAccentColor, size: 60)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(user.name).font(.cTitle)
                                let role = [user.title, user.department, user.pronouns].compactMap { $0?.nonEmpty }.joined(separator: " · ")
                                if !role.isEmpty { Text(role).font(.cFootnote).foregroundStyle(.secondary) }
                                Text("@\(user.username)").font(.cCaption).foregroundStyle(.secondary)
                            }
                        }
                        .padding(.vertical, 6)
                        if let status = user.statusMessage?.nonEmpty {
                            Label(status, systemImage: "bubble.left").font(.cFootnote)
                        }
                    }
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
            .navigationTitle("Me")
            .refreshable { await model.refreshUser() }
            .confirmationDialog("Sign out of \(model.serverHost)?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await model.signOut() } }
            }
        }
    }
}
