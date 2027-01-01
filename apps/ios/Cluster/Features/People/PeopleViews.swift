import SwiftUI

struct PeopleView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""

    var body: some View {
        Loader(load: { try await model.client.get("/api/users", as: [Profile].self).filter { $0.archived != true } }) { people, _ in
            let shown = query.nonEmpty.map { term in
                people.filter { person in [person.name, person.username, person.role].contains { field in field.localizedCaseInsensitiveContains(term) } }
            } ?? people
            let groups = Dictionary(grouping: shown) { person in
                switch person.accountType {
                case "contractor": "Contractors"
                case "client": "Clients"
                case "guest": "Guests"
                default: "Studio"
                }
            }
            List {
                if shown.isEmpty { EmptyNote(text: "No one matches") }
                ForEach(["Studio", "Contractors", "Clients", "Guests"], id: \.self) { key in
                    if let members = groups[key] {
                        Section(key) {
                            ForEach(members.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }) { person in
                                RouteLink(value: Route.person(id: person.id)) { PersonRow(person: person) }
                            }
                        }
                    }
                }
            }
        }
        // Outside the loader, so the field is there from the start.
        .searchable(text: $query, prompt: "Search people")
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct PersonRow: View {
    @Environment(AppModel.self) private var model
    let person: Profile
    var body: some View {
        HStack(spacing: 12) {
            ZStack(alignment: .bottomTrailing) {
                Avatar(name: person.name, url: person.avatarUrl, accent: person.personalAccentColor, size: 40)
                Circle()
                    .fill(Self.presenceColor(model.presence(of: person.id)))
                    .frame(width: 11, height: 11)
                    .overlay(Circle().stroke(Color(.systemBackground), lineWidth: 2))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(person.name).font(.cHeadline)
                let detail = person.statusMessage?.nonEmpty ?? person.role
                if !detail.isEmpty { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
            }
        }
        .padding(.vertical, 2)
    }

    /// Same colours as the web: only a connected person gets green, orange or red.
    static func presenceColor(_ presence: String) -> Color {
        switch presence {
        case "available": .green
        case "focus": .red
        case "away": .orange
        default: .gray
        }
    }
}

struct ProfileView: View {
    @Environment(AppModel.self) private var model
    let userId: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/users/\(userId)/profile", as: Profile.self) }) { person, _ in
            List {
                Section {
                    ProfileBanner(name: person.name, avatar: person.avatarUrl, banner: person.profileBanner, accent: person.personalAccentColor,
                                  username: person.username, role: person.role, bio: person.profileBio, status: person.statusMessage)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
                let contact = ContactLine.lines(for: person)
                if !contact.isEmpty || !(person.profileLinks ?? []).isEmpty {
                    Section("Contact") {
                        ForEach(contact, id: \.text) { line in
                            if let url = line.url { Link(destination: url) { Label(line.text, systemImage: line.icon) } } else { Label(line.text, systemImage: line.icon) }
                        }
                        ForEach(person.profileLinks ?? [], id: \.url) { link in
                            if let url = URL(string: link.url) { Link(destination: url) { Label(link.label?.nonEmpty ?? link.url, systemImage: "link") } }
                        }
                    }
                }
                Section {
                    if let timezone = person.timezone?.nonEmpty, let zone = TimeZone(identifier: timezone) {
                        LabeledContent("Local time", value: Date.now.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone)))
                    }
                    if let joined = person.joinedAt {
                        LabeledContent("Joined", value: joined.formatted(date: .abbreviated, time: .omitted))
                    }
                }
                if let activity = person.recentActivity, !activity.isEmpty {
                    Section("Recent activity") {
                        ForEach(activity.prefix(8)) { item in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.title ?? "Update").font(.cBody)
                                Text([item.message?.nonEmpty, Format.relative(item.createdAt).nonEmpty].compactMap { $0 }.joined(separator: " · "))
                                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Banner, avatar overlapping it, then name, role, bio and status, like the web profile.
struct ProfileBanner: View {
    @Environment(AppModel.self) private var model
    let name: String
    let avatar: String?
    let banner: String?
    let accent: String?
    let username: String
    let role: String
    let bio: String?
    let status: String?

    var body: some View {
        let tint = Color(hex: accent) ?? .clusterAccent
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                LinearGradient(colors: [tint, tint.opacity(0.35), Color(red: 0.55, green: 0.42, blue: 1).opacity(0.6)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                if let banner, let api = model.api {
                    AsyncImage(url: api.url(for: banner)) { image in image.resizable().scaledToFill() } placeholder: { Color.clear }
                }
            }
            .frame(height: 130)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))

            Avatar(name: name, url: avatar, accent: accent, size: 84)
                .padding(4)
                .background(Circle().fill(Color(.systemGroupedBackground)))
                .padding(.leading, 18)
                .padding(.top, -46)

            VStack(alignment: .leading, spacing: 4) {
                Text(name).font(Brand.font(26, .bold, relativeTo: .title))
                Text("@\(username)").font(.cFootnote).foregroundStyle(.secondary)
                if !role.isEmpty { Text(role).font(.cCallout).padding(.top, 4) }
                if let bio = bio?.nonEmpty { Text(bio).font(.cCallout).foregroundStyle(.secondary).padding(.top, 2) }
                if let status = status?.nonEmpty {
                    Label(status, systemImage: "bubble.left.fill")
                        .font(.cFootnote)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .clusterGlass(in: Capsule(), tint: tint.opacity(0.2))
                        .padding(.top, 8)
                }
            }
            .padding(.horizontal, 6)
            .padding(.top, 8)
            .padding(.bottom, 6)
        }
    }
}

private struct ContactLine {
    let icon: String
    let text: String
    let url: URL?

    static func lines(for person: Profile) -> [ContactLine] {
        var lines: [ContactLine] = []
        if let email = person.email?.nonEmpty { lines.append(ContactLine(icon: "envelope", text: email, url: URL(string: "mailto:\(email)"))) }
        if let phone = person.phoneNumber?.nonEmpty {
            let digits = phone.filter { character in "+0123456789".contains(character) }
            lines.append(ContactLine(icon: "phone", text: phone, url: URL(string: "tel:\(digits)")))
        }
        if let site = person.profileWebsite?.nonEmpty { lines.append(ContactLine(icon: "globe", text: site, url: URL(string: site))) }
        return lines
    }
}
