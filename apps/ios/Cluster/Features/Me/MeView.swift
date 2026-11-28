import SwiftUI

struct MeView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmingSignOut = false

    var body: some View {
        NavigationStack {
            List {
                if let user = model.user {
                    Section {
                        ProfileHeader(user: user)
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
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
            .clusterScreen()
            .navigationTitle("Me")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await model.refreshUser() }
            .confirmationDialog("Sign out of \(model.serverHost)?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await model.signOut() } }
            }
        }
    }
}

/// Banner, avatar overlapping it, then name, role and bio, like the web profile.
private struct ProfileHeader: View {
    @Environment(AppModel.self) private var model
    let user: User

    var body: some View {
        let accent = Color(hex: user.personalAccentColor) ?? .clusterAccent
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                LinearGradient(colors: [accent, accent.opacity(0.35), Color(red: 0.55, green: 0.42, blue: 1).opacity(0.6)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                if let banner = user.profileBanner, let api = model.api {
                    AsyncImage(url: api.url(for: banner)) { image in image.resizable().scaledToFill() } placeholder: { Color.clear }
                }
            }
            .frame(height: 130)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))

            Avatar(name: user.name, url: user.avatarUrl, accent: user.personalAccentColor, size: 84)
                .padding(4)
                .background(Circle().fill(Color(.systemGroupedBackground)))
                .padding(.leading, 18)
                .padding(.top, -46)

            VStack(alignment: .leading, spacing: 4) {
                Text(user.name).font(Brand.font(26, .bold, relativeTo: .title))
                Text("@\(user.username)").font(.cFootnote).foregroundStyle(.secondary)
                let role = [user.title, user.department, user.pronouns].compactMap { $0?.nonEmpty }.joined(separator: " · ")
                if !role.isEmpty { Text(role).font(.cCallout).padding(.top, 4) }
                if let bio = user.profileBio?.nonEmpty { Text(bio).font(.cCallout).foregroundStyle(.secondary).padding(.top, 2) }
                if let status = user.statusMessage?.nonEmpty {
                    Label(status, systemImage: "bubble.left.fill")
                        .font(.cFootnote)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .clusterGlass(in: Capsule(), tint: accent.opacity(0.2))
                        .padding(.top, 8)
                }
            }
            .padding(.horizontal, 6)
            .padding(.top, 8)
            .padding(.bottom, 6)
        }
    }
}
