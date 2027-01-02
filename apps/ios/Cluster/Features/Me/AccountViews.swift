import PhotosUI
import SwiftUI
import UserNotifications

/// Your account as the server stores it, for the settings screens.
struct AccountSnapshot: Decodable {
    struct Account: Decodable {
        let displayName: String?
        let preferredName: String?
        let pronouns: String?
        let profileBio: String?
        let phoneNumber: String?
        let timezone: String?
        let profileWebsite: String?
        let personalAccentColor: String?
        let profileRevision: Int?
        let avatarUrl: String?
        let username: String
        let status: String?
        let statusMessage: String?
    }
    var preferences: [String: AnyCodable]
    let user: Account

    /// A change shown straight away, before the server answers. Objects
    /// merge, as they do on the server.
    mutating func apply(_ key: String, _ value: Any) {
        if let changes = value as? [String: Any] {
            preferences[key] = AnyCodable(nested(key).merging(changes) { _, new in new })
        } else {
            preferences[key] = AnyCodable(value)
        }
    }

    func flag(_ key: String, default value: Bool = true) -> Bool { preferences[key]?.value as? Bool ?? value }
    func text(_ key: String, default value: String) -> String { preferences[key]?.value as? String ?? value }
    func nested(_ key: String) -> [String: Any] { preferences[key]?.value as? [String: Any] ?? [:] }
}

/// Saves a few preference keys; the server merges them into the rest.
@MainActor
func savePreferences(_ model: AppModel, _ values: [String: Any]) async throws {
    try await model.client.call("PATCH", "/api/me/preferences", ["preferences": values])
}

struct ProfileEditor: View {
    @Environment(AppModel.self) private var model
    @State private var name = ""
    @State private var preferred = ""
    @State private var pronouns = ""
    @State private var bio = ""
    @State private var phone = ""
    @State private var website = ""
    @State private var timezone = TimeZone.current.identifier
    @State private var accent: String?
    @State private var revision: Int?
    @State private var avatar: String?
    @State private var photo: PhotosPickerItem?
    @State private var loaded = false
    @State private var busy = false
    @State private var note: String?

    var body: some View {
        Form {
            Section {
                HStack(spacing: 16) {
                    Avatar(name: name.nonEmpty ?? model.user?.name ?? "", url: avatar, accent: accent, size: 64)
                    PhotosPicker(selection: $photo, matching: .images) { Text("Change photo") }
                }
                .listRowBackground(Color.clear)
            }
            Section {
                TextField("Display name", text: $name)
                TextField("Preferred name", text: $preferred)
                TextField("Pronouns", text: $pronouns)
            }
            Section("About") {
                TextField("Bio", text: $bio, axis: .vertical).lineLimit(3...6)
                TextField("Website", text: $website).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Phone", text: $phone).keyboardType(.phonePad).textContentType(.telephoneNumber)
                Picker("Time zone", selection: $timezone) {
                    ForEach(TimeZone.knownTimeZoneIdentifiers.sorted(), id: \.self) { Text($0.replacingOccurrences(of: "_", with: " ")).tag($0) }
                }
            }
            Section("Accent") {
                HStack(spacing: 0) {
                    ForEach(NewProjectView.colors, id: \.self) { hex in
                        Button { accent = hex } label: {
                            Circle().fill(Color(hex: hex) ?? .clusterAccent).frame(width: 26, height: 26)
                                .overlay { if accent == hex { Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.white) } }
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(hex)
                    }
                }
            }
            if let note { Section { Text(note).font(.cFootnote).foregroundStyle(note == "Saved" ? Color.secondary : .red) } }
        }
        .clusterScreen()
        .navigationTitle("Profile")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(!loaded || busy)
            }
        }
        .task { await load() }
        .onChange(of: photo) { _, picked in if let picked { Task { await upload(picked) } } }
    }

    private func load() async {
        guard let account = try? await model.client.get("/api/me/preferences", as: AccountSnapshot.self).user else { return }
        name = account.displayName ?? ""
        preferred = account.preferredName ?? ""
        pronouns = account.pronouns ?? ""
        bio = account.profileBio ?? ""
        phone = account.phoneNumber ?? ""
        website = account.profileWebsite ?? ""
        timezone = account.timezone?.nonEmpty ?? TimeZone.current.identifier
        accent = account.personalAccentColor
        revision = account.profileRevision
        avatar = account.avatarUrl
        loaded = true
    }

    private func save() async {
        busy = true
        defer { busy = false }
        func orNull(_ text: String) -> Any { text.nonEmpty ?? NSNull() }
        var body: [String: Any] = [
            "displayName": orNull(name), "preferredName": orNull(preferred), "pronouns": orNull(pronouns),
            "profileBio": bio, "phoneNumber": orNull(phone), "profileWebsite": website.trimmingCharacters(in: .whitespaces), "timezone": timezone,
        ]
        if let accent { body["personalAccentColor"] = accent }
        if let revision { body["expectedProfileRevision"] = revision }
        do {
            try await model.client.call("PATCH", "/api/me/profile", body)
            await model.refreshUser()
            await load()
            note = "Saved"
        } catch {
            note = error.localizedDescription
        }
    }

    private func upload(_ item: PhotosPickerItem) async {
        defer { photo = nil }
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else { note = "Couldn't read that photo."; return }
        let side: CGFloat = 512
        let scale = min(1, side / max(image.size.width, image.size.height))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let resized = UIGraphicsImageRenderer(size: size).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let jpeg = resized.jpegData(compressionQuality: 0.85) else { return }
        do {
            try await model.client.call("POST", "/api/me/avatar", [
                "originalName": "avatar.jpg", "mimeType": "image/jpeg", "sizeBytes": jpeg.count,
                "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString(),
            ])
            await model.refreshUser()
            avatar = model.user?.avatarUrl
            note = "Saved"
        } catch {
            note = error.localizedDescription
        }
    }
}

/// Your availability and a short status line.
struct StatusEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    static let options = [("available", "Available", Color.green), ("busy", "Busy", .orange), ("focus", "Focusing", .purple),
                          ("do_not_disturb", "Do not disturb", .red), ("away", "Away", .gray)]
    @State private var availability = "available"
    @State private var message = ""
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                ForEach(Self.options, id: \.0) { option in
                    Button { availability = option.0 } label: {
                        HStack {
                            Circle().fill(option.2).frame(width: 10, height: 10)
                            Text(option.1).foregroundStyle(.primary)
                            Spacer()
                            if availability == option.0 { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent) }
                        }
                    }
                    .tint(.primary)
                }
            }
            Section("Status message") {
                TextField("What are you working on?", text: $message)
                if !message.isEmpty { Button("Clear message", role: .destructive) { message = "" } }
            }
            if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
        }
        .clusterScreen()
        .navigationTitle("Status")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await save() } } } }
        .onAppear {
            availability = model.user?.status.flatMap { status in Self.options.first { $0.0 == status }?.0 } ?? "available"
            message = model.user?.statusMessage ?? ""
        }
    }

    private func save() async {
        do {
            try await model.client.call("PATCH", "/api/me/presence", ["availability": availability, "message": message.nonEmpty.map { $0 as Any } ?? NSNull()])
            await model.refreshUser()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// What reaches you and when.
struct NotificationSettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var snapshot: AccountSnapshot?
    @State private var error: String?
    @State private var systemAllowed: Bool?

    static let digests = [("off", "Off"), ("daily", "Daily"), ("weekly", "Weekly")]
    static let quietBehaviours = [("silent", "Silence everything"), ("critical-only", "Critical only"), ("normal", "Deliver normally")]
    /// The same groups as on the web, and what each does until it's changed.
    static let groups: [(key: String, label: String, detail: String, popup: Bool, phone: Bool)] = [
        ("needs", "Needs you", "Approvals, mentions, due dates", true, true),
        ("messages", "Messages", "Chats and replies", true, true),
        ("following", "Following", "Your work, things you follow", false, false),
        ("studio", "Studio", "Announcements, releases", false, false),
        ("system", "System", "Security, backups, server", false, false),
    ]

    var body: some View {
        Form {
            if let snapshot {
                Section {
                    if systemAllowed == false {
                        Button("Allow notifications in Settings") {
                            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                        }
                    }
                    ForEach(Self.groups, id: \.key) { group in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(group.label)
                                Text(group.detail).font(.cCaption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 8)
                            channel(group.key, "show", "list.bullet", "\(group.label): show in the list", true, snapshot).disabled(group.key == "needs")
                            channel(group.key, "popup", "macwindow", "\(group.label): pop up on computers", group.popup, snapshot)
                            channel(group.key, "phone", "iphone", "\(group.label): send to this phone", group.phone, snapshot)
                        }
                    }
                    Toggle("Meeting countdowns", isOn: flag("liveActivityMeetings", snapshot))
                } footer: {
                    Text("\(Image(systemName: "list.bullet")) in the list   \(Image(systemName: "macwindow")) pops up   \(Image(systemName: "iphone")) on your phone")
                }
                Section("Layout") {
                    Picker("Size", selection: nested("notificationLayout", "style", default: "cards", snapshot)) { Text("Cards").tag("cards"); Text("Compact").tag("compact") }
                    Picker("Order", selection: nested("notificationLayout", "order", default: "needs", snapshot)) { Text("Needs you first").tag("needs"); Text("Newest first").tag("time"); Text("By project").tag("project") }
                    Toggle("Show what people wrote", isOn: Binding(get: { (snapshot.nested("notificationLayout")["quotes"] as? Bool) ?? true }, set: { set("notificationLayout", ["quotes": $0]) }))
                }
                Section("Quiet hours") {
                    Toggle("Quiet hours", isOn: flag("userQuietHoursEnabled", snapshot, default: false))
                    if snapshot.flag("userQuietHoursEnabled", default: false) {
                        DatePicker("From", selection: time("userQuietHoursStart", default: "22:00", snapshot), displayedComponents: .hourAndMinute)
                        DatePicker("Until", selection: time("userQuietHoursEnd", default: "07:00", snapshot), displayedComponents: .hourAndMinute)
                        Picker("During quiet hours", selection: binding("notificationQuietHoursBehavior", default: "critical-only", snapshot)) {
                            ForEach(Self.quietBehaviours, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                }
                Section("Summary") {
                    Picker("Summary", selection: binding("userDigestCadence", default: "daily", snapshot)) {
                        ForEach(Self.digests, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    if snapshot.text("userDigestCadence", default: "daily") != "off" {
                        DatePicker("At", selection: time("userDigestTime", default: "09:00", snapshot), displayedComponents: .hourAndMinute)
                    }
                }
                Section {
                    let report = DailyReport(snapshot.nested("userDailyReport"))
                    Toggle("Daily report", isOn: Binding(get: { report.on }, set: { on in save(report) { $0.on = on } }))
                    if report.on {
                        DatePicker("At", selection: Binding(get: { Self.date(report.time) }, set: { date in save(report) { $0.time = Self.clock(date) } }), displayedComponents: .hourAndMinute)
                        Picker("About", selection: Binding(get: { report.parts.count == 1 ? report.parts[0] : "both" }, set: { part in save(report) { $0.parts = part == "both" ? ["channels", "work"] : [part] } })) {
                            Text("Channels and work").tag("both"); Text("Channels").tag("channels"); Text("Work").tag("work")
                        }
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
            if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
        }
        .clusterScreen()
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        do { snapshot = try await model.client.get("/api/me/preferences", as: AccountSnapshot.self); error = nil }
        catch { self.error = error.localizedDescription }
        // Last, so the settings never wait on the system's answer.
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        systemAllowed = status == .notDetermined ? nil : status != .denied
    }

    private func set(_ key: String, _ value: Any) {
        // Shown at once; a failed save puts the saved value back.
        snapshot?.apply(key, value)
        Task {
            do { try await savePreferences(model, [key: value]); error = nil } catch { self.error = error.localizedDescription }
            await load()
        }
    }

    private func flag(_ key: String, _ snapshot: AccountSnapshot, default value: Bool = true) -> Binding<Bool> {
        Binding(get: { snapshot.flag(key, default: value) }, set: { set(key, $0) })
    }

    /// One switch: lit when that group goes there.
    private func channel(_ group: String, _ key: String, _ symbol: String, _ label: String, _ value: Bool, _ snapshot: AccountSnapshot) -> some View {
        let saved = snapshot.nested("notificationGroups")[group] as? [String: Any] ?? [:]
        let shown = group == "needs" || (saved["show"] as? Bool ?? true)
        let on = key == "show" ? shown : shown && (saved[key] as? Bool ?? value)
        return Toggle(isOn: Binding(get: { on }, set: { set("notificationGroups", [group: [key: $0]]) })) { Image(systemName: symbol).frame(width: 22, height: 22) }
            .toggleStyle(.button).buttonBorderShape(.circle).labelStyle(.iconOnly)
            .disabled(key != "show" && !shown)
            .accessibilityLabel(label)
    }

    private func nested(_ key: String, _ field: String, default value: String, _ snapshot: AccountSnapshot) -> Binding<String> {
        Binding(get: { snapshot.nested(key)[field] as? String ?? value }, set: { set(key, [field: $0]) })
    }

    private func binding(_ key: String, default value: String, _ snapshot: AccountSnapshot) -> Binding<String> {
        Binding(get: { snapshot.text(key, default: value) }, set: { set(key, $0) })
    }

    private func time(_ key: String, default value: String, _ snapshot: AccountSnapshot) -> Binding<Date> {
        Binding(get: { Self.date(snapshot.text(key, default: value)) }, set: { set(key, Self.clock($0)) })
    }

    private static func date(_ clock: String) -> Date {
        let parts = clock.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.last ?? 0, second: 0, of: .now) ?? .now
    }

    private static func clock(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    /// The report arrives by this phone's clock.
    private struct DailyReport {
        var on: Bool, time: String, parts: [String]
        init(_ saved: [String: Any]) {
            on = saved["on"] as? Bool ?? false
            time = saved["time"] as? String ?? "09:00"
            parts = (saved["parts"] as? [Any])?.compactMap { $0 as? String } ?? ["channels", "work"]
        }
        var body: [String: Any] { ["on": on, "time": time, "timeZone": TimeZone.current.identifier, "parts": parts] }
    }

    private func save(_ report: DailyReport, _ change: (inout DailyReport) -> Void) {
        var next = report
        change(&next)
        set("userDailyReport", next.body)
    }
}

/// Whether others see that you've read or are typing.
struct ChatPrivacyView: View {
    @Environment(AppModel.self) private var model
    @State private var receipts = true
    @State private var typing = true
    @State private var loaded = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                Toggle("Read receipts", isOn: $receipts)
                Toggle("Typing indicator", isOn: $typing)
            } footer: {
                Text("When off, others don't see when you've read or are typing, and you don't see theirs. Each conversation can override this.")
            }
            if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
        }
        .clusterScreen()
        .navigationTitle("Chat privacy")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if let snapshot = try? await model.client.get("/api/me/preferences", as: AccountSnapshot.self) {
                receipts = snapshot.flag("userChatReadReceipts")
                typing = snapshot.flag("userChatTyping")
            }
            loaded = true
        }
        .onChange(of: receipts) { _, value in if loaded { save("userChatReadReceipts", value) } }
        .onChange(of: typing) { _, value in if loaded { save("userChatTyping", value) } }
    }

    private func save(_ key: String, _ value: Bool) {
        Task {
            do { try await savePreferences(model, [key: value]); error = nil } catch { self.error = error.localizedDescription }
        }
    }
}
