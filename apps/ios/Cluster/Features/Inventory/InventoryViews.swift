import SwiftUI

// MARK: - Models

struct InventoryAsset: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    let kind: String
    let provider: String?
    let reference: String?
    let location: String?
    let notes: String?
    let url: String?
    let capacity: Int?
    let status: String
    let photoExt: String?
    let warrantyUntil: Date?
    let renewsOn: Date?
    let allocated: Int?
    let available: Int?

    var isEquipment: Bool { kind == "physical" || kind == "equipment" }
    var symbol: String {
        switch kind {
        case "license", "subscription", "seat": "key.horizontal"
        case "software": "app.badge"
        case "physical": "shippingbox"
        default: "camera"
        }
    }
}

struct InventoryAllocation: Decodable, Identifiable, Hashable {
    let id: String
    let userId: String
    let quantity: Int
    let dueAt: Date?
}

struct MyAllocation: Decodable, Identifiable, Hashable {
    let id: String
    let status: String
    let effectiveStatus: String?
    let dueAt: Date?
    let expiresAt: Date?
    let idleNoticeAt: Date?
    let asset: InventoryAsset
}

struct MyAllocations: Decodable { let allocations: [MyAllocation] }

struct AssignedKey: Decodable, Identifiable, Hashable {
    struct Pool: Decodable, Hashable { let title: String; let kind: String?; let provider: String? }
    let id: String
    let status: String
    let revision: Int
    let expiresAt: Date?
    let pool: Pool
}

struct AssignedKeys: Decodable { let keys: [AssignedKey] }

struct InventoryRequest: Decodable, Identifiable, Hashable {
    let id: String
    let operation: String
    let targetId: String
    let userId: String
    let quantity: Int?
    let expiresAt: Date?
    let status: String
    let reason: String?
    let requestedById: String?
}

// MARK: - Inventory home

/// Gear and licences checked out to you; for admins, everything plus approvals.
struct InventoryView: View {
    @Environment(AppModel.self) private var model
    @State private var revealing: AssignedKey?
    @State private var pin = ""
    @State private var revealed: (id: String, value: String)?
    @State private var scanning = false
    @State private var error: String?
    @State private var filter = "all"
    @State private var query = ""

    private struct Loaded {
        let mine: [MyAllocation]
        let keys: [AssignedKey]
        let all: [InventoryAsset]?
        let pending: Int
    }

    var body: some View {
        Loader(load: load) { data, reload in
            List {
                Section {
                    ScanHero { scanning = true }
                    if let all = data.all { InventoryStats(assets: all) }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                .listRowSeparator(.hidden)
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                Section("Checked out to you") {
                    if data.mine.isEmpty { EmptyNote(text: "Nothing checked out to you") }
                    ForEach(data.mine) { allocation in
                        NavigationLink(value: Route.asset(id: allocation.asset.id)) { AllocationRow(allocation: allocation) }
                            .swipeActions {
                                if allocation.idleNoticeAt != nil {
                                    Button("Still using") { Task { await markInUse(allocation, reload) } }.tint(.clusterAccent)
                                }
                            }
                    }
                }
                if !data.keys.isEmpty {
                    Section {
                        ForEach(data.keys) { key in keyRow(key) }
                    } header: { Text("License keys") } footer: {
                        Text("Keys show for 20 seconds after \(FaceUnlock.isOn(model.api) ? FaceUnlock.name : "you enter your PIN").")
                    }
                }
                if let all = data.all {
                    if data.pending > 0 {
                        Section {
                            NavigationLink(value: Route.inventoryApprovals) {
                                LabeledContent("Approvals") { Pill(text: "\(data.pending) waiting", color: .orange) }
                            }
                        }
                    }
                    Section {
                        Picker("Show", selection: $filter) {
                            Text("All").tag("all"); Text("Available").tag("available"); Text("Out").tag("out")
                        }
                        .pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 8, trailing: 0))
                        let shown = catalogue(all)
                        if shown.isEmpty { EmptyNote(text: query.isEmpty ? "Nothing here" : "No matches") }
                        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                            ForEach(shown) { asset in
                                NavigationLink(value: Route.asset(id: asset.id)) { AssetCard(asset: asset) }.buttonStyle(.plain)
                            }
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    } header: { Text("All items · \(all.count)") }
                }
            }
            .searchable(text: $query, prompt: "Search inventory")
            .alert("Enter your PIN", isPresented: Binding(get: { revealing != nil }, set: { if !$0 { revealing = nil; pin = "" } })) {
                SecureField("PIN", text: $pin).keyboardType(.numberPad)
                Button("Cancel", role: .cancel) {}
                Button("Show key") { if let key = revealing { Task { await reveal(key) } } }
            } message: { Text(revealing.map { "To show the key for \($0.pool.title)." } ?? "") }
        }
        .navigationTitle("Inventory")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $scanning) { ScanView() }
    }

    private func catalogue(_ assets: [InventoryAsset]) -> [InventoryAsset] {
        assets
            .filter { filter == "all" || (filter == "available" ? AssetStatus($0) == .available : AssetStatus($0) == .out) }
            .filter { asset in
                guard let term = query.nonEmpty else { return true }
                return [asset.title, asset.reference, asset.provider, asset.location].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(term) }
            }
            .sorted { $0.title.localizedCompare($1.title) == .orderedAscending }
    }

    @ViewBuilder
    private func keyRow(_ key: AssignedKey) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Label(key.pool.title, systemImage: "key.horizontal").font(.cBody)
                Spacer()
                if key.status == "assigned" && revealed?.id != key.id {
                    Button("Show") { Task { await show(key) } }.font(.cFootnote)
                }
            }
            if let revealed, revealed.id == key.id {
                HStack {
                    Text(revealed.value).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                    Spacer()
                    Button { copy(revealed.value) } label: { Image(systemName: "doc.on.doc") }.accessibilityLabel("Copy key")
                }
            }
            Text([key.pool.provider, key.status == "assigned" ? nil : key.status.capitalized, key.expiresAt.map { "Expires \(Format.due($0))" }]
                .compactMap { $0 }.joined(separator: " · "))
                .font(.cCaption).foregroundStyle(.secondary)
        }
    }

    private func load() async throws -> Loaded {
        let api = model.client
        async let mine = api.get("/api/me/inventory/allocations", as: MyAllocations.self)
        async let keys = try? api.get("/api/me/inventory/keys", as: AssignedKeys.self)
        var all: [InventoryAsset]?
        var pending = 0
        if model.user?.isAdmin == true {
            struct Assets: Decodable { let assets: [InventoryAsset] }
            struct Requests: Decodable { let requests: [InventoryRequest] }
            async let assets = try? api.get("/api/admin/inventory/assets", as: Assets.self)
            async let requests = try? api.get("/api/admin/inventory/access-requests", as: Requests.self)
            all = await assets?.assets
            pending = await requests?.requests.filter { $0.status == "pending" && $0.requestedById != model.user?.id }.count ?? 0
        }
        return Loaded(mine: try await mine.allocations.filter { $0.status == "active" }, keys: (await keys)?.keys ?? [], all: all, pending: pending)
    }

    /// Face ID when it's on, otherwise the PIN prompt.
    private func show(_ key: AssignedKey) async {
        guard FaceUnlock.isOn(model.api) else { revealing = key; return }
        do {
            let proof = try await FaceUnlock.proof(model.client, purpose: "reveal_assigned_inventory_key", reason: "Show the key for \(key.pool.title)")
            await reveal(key, credential: proof)
        } catch FaceUnlock.Failure.cancelled {
        } catch {
            revealing = key // fall back to the PIN
        }
    }

    private func reveal(_ key: AssignedKey, credential: String? = nil) async {
        let code = credential ?? pin
        pin = ""
        revealing = nil
        struct Revealed: Decodable { let value: String }
        do {
            let result = try await model.client.call("POST", "/api/me/inventory/keys/\(key.id)/reveal", ["expectedRevision": key.revision, "pin": code], as: Revealed.self)
            revealed = (key.id, result.value)
            error = nil
            try? await Task.sleep(for: .seconds(20))
            if revealed?.id == key.id { revealed = nil }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func copy(_ value: String) {
        // Local only, and gone after a minute.
        UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: value]], options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(60)])
    }

    private func markInUse(_ allocation: MyAllocation, _ reload: () async -> Void) async {
        do { try await model.client.call("POST", "/api/me/inventory/allocations/\(allocation.id)/in-use"); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }
}

private struct AllocationRow: View {
    let allocation: MyAllocation
    var body: some View {
        HStack(spacing: 12) {
            AssetThumb(asset: allocation.asset).frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(allocation.asset.title).font(.cBody)
                Text(detail).font(.cCaption).foregroundStyle(overdue ? .red : .secondary)
            }
            Spacer(minLength: 0)
            if allocation.idleNoticeAt != nil { Pill(text: "Still using?", color: .orange) }
        }
    }
    private var overdue: Bool { allocation.dueAt.map { $0 < .now } ?? false }
    private var detail: String {
        [allocation.asset.provider, allocation.asset.reference,
         allocation.dueAt.map { overdue ? "Overdue · \(Format.due($0))" : "Due \(Format.due($0))" },
         allocation.expiresAt.map { "Until \(Format.due($0))" }].compactMap { $0?.nonEmpty }.joined(separator: " · ")
    }
}

struct AssetThumb: View {
    @Environment(AppModel.self) private var model
    let asset: InventoryAsset
    var body: some View {
        Group {
            if asset.photoExt != nil, let api = model.api {
                AsyncImage(url: api.url(for: "/api/inventory/assets/\(asset.id)/photo")) { $0.resizable().scaledToFill() } placeholder: { symbol }
            } else {
                symbol
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
    private var symbol: some View {
        ZStack { Color.clusterAccent.opacity(0.14); Image(systemName: asset.symbol).font(.title2).foregroundStyle(Color.clusterAccent) }
    }
}

// MARK: - One item

private struct AdminAssetDetail: Decodable {
    let asset: InventoryAsset
    let allocations: [InventoryAllocation]
    let allocated: Int
}

private struct AssetDetail {
    var asset: InventoryAsset?
    var allocations: [InventoryAllocation] = []
    var allocated = 0
    var names: [String: String] = [:]
    var people: [Profile] = []
    /// Non-admins only see their own checkout.
    var mine: MyAllocation?
    var shown: InventoryAsset? { asset ?? mine?.asset }
}

/// An item's details, who has it, and checking it out or in.
struct AssetView: View {
    @Environment(AppModel.self) private var model
    let assetID: String
    @State private var busy = false
    @State private var failure: String?
    @State private var choosing = false
    @State private var hasDue = false
    @State private var due = Calendar.current.date(byAdding: .day, value: 7, to: .now) ?? .now

    var body: some View {
        Loader(load: load) { item, reload in
            List {
                if let asset = item.shown {
                    Section {
                        VStack(alignment: .leading, spacing: 12) {
                            AssetThumb(asset: asset)
                                .frame(maxWidth: .infinity)
                                .frame(height: asset.photoExt == nil ? 120 : 220)
                            HStack(alignment: .firstTextBaseline) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(asset.title).font(.cTitle)
                                    Text([asset.kind.capitalized, asset.provider, asset.reference].compactMap { $0?.nonEmpty }.joined(separator: " · "))
                                        .font(.cFootnote).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 8)
                                if model.user?.isAdmin == true || item.mine == nil { Pill(text: AssetStatus(asset).label, color: AssetStatus(asset).color) }
                                else { Pill(text: "Yours", color: .clusterAccent) }
                            }
                            quickActions(item, reload)
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 8, trailing: 0))
                    }
                    Section {
                        if let reference = asset.reference?.nonEmpty { LabeledContent("Reference", value: reference) }
                        if let location = asset.location?.nonEmpty { LabeledContent("Location", value: location) }
                        if let warranty = asset.warrantyUntil { LabeledContent("Warranty until", value: warranty.formatted(date: .abbreviated, time: .omitted)) }
                        if let renews = asset.renewsOn { LabeledContent("Renews", value: renews.formatted(date: .abbreviated, time: .omitted)) }
                        if let link = asset.url, let url = URL(string: link) { Link(destination: url) { Label("Open link", systemImage: "link") } }
                        if let notes = asset.notes?.nonEmpty { Text(notes).font(.cFootnote).foregroundStyle(.secondary) }
                    }
                }
                if model.user?.isAdmin == true, let asset = item.asset {
                    Section("Checked out · \(item.allocated) of \(asset.capacity ?? 1)") {
                        if item.allocations.isEmpty { EmptyNote(text: "Nobody has this") }
                        ForEach(item.allocations) { allocation in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.names[allocation.userId] ?? "Unknown person")
                                    if let due = allocation.dueAt {
                                        Text(due < .now ? "Overdue · \(Format.due(due))" : "Due \(Format.due(due))")
                                            .font(.cFootnote).foregroundStyle(due < .now ? .red : .secondary)
                                    }
                                }
                                Spacer()
                                if asset.isEquipment {
                                    Button("Check in") { Task { await act(reload) { try await checkIn(allocation) } } }
                                        .buttonStyle(.bordered).disabled(busy)
                                }
                            }
                        }
                    }
                    if asset.isEquipment, asset.status == "active", item.allocated < (asset.capacity ?? 1) {
                        Section {
                            Toggle("Due back", isOn: $hasDue.animation())
                            if hasDue { DatePicker("Due", selection: $due, in: Date.now..., displayedComponents: .date) }
                            if let me = model.user?.id, !item.allocations.contains(where: { $0.userId == me }) {
                                Button { Task { await act(reload) { try await checkOut(to: me) } } } label: {
                                    Label("Check out to me", systemImage: "arrow.up.forward.circle")
                                }
                                .disabled(busy)
                            }
                            Button { choosing = true } label: { Label("Check out to someone", systemImage: "person.crop.circle.badge.plus") }
                                .disabled(busy)
                        }
                    }
                } else if let mine = item.mine {
                    Section {
                        LabeledContent("You have this", value: mine.dueAt.map { "Due \(Format.due($0))" } ?? "No due date")
                    }
                } else if item.shown == nil {
                    EmptyNote(text: "This item isn't checked out to you")
                }
                if let failure { Text(failure).font(.cFootnote).foregroundStyle(.red).listRowBackground(Color.clear) }
                if let base = model.api?.baseURL, let url = URL(string: "\(base.absoluteString)/#inventory/assets/\(assetID)") {
                    Link(destination: url) { Label("Open in Cluster", systemImage: "safari") }
                }
            }
            .sheet(isPresented: $choosing) {
                NavigationStack {
                    List(item.people.filter { person in !item.allocations.contains { $0.userId == person.id } }) { person in
                        Button {
                            choosing = false
                            Task { await act(reload) { try await checkOut(to: person.id) } }
                        } label: {
                            HStack(spacing: 12) {
                                Avatar(name: person.name, url: person.avatarUrl, accent: person.personalAccentColor, size: 30)
                                Text(person.name).foregroundStyle(.primary)
                            }
                        }
                    }
                    .navigationTitle("Check out to")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { choosing = false } } }
                }
            }
        }
        .navigationTitle("Item")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The one thing you most likely came to do, as a big button.
    @ViewBuilder
    private func quickActions(_ item: AssetDetail, _ reload: @escaping () async -> Void) -> some View {
        if model.user?.isAdmin == true, let asset = item.asset, asset.isEquipment, asset.status == "active", let me = model.user?.id {
            let mine = item.allocations.first { $0.userId == me }
            let canCheckOut = item.allocated < (asset.capacity ?? 1)
            HStack(spacing: 10) {
                if let mine {
                    Button { Task { await act(reload) { try await checkIn(mine) } } } label: {
                        Label("Check in", systemImage: "arrow.down.backward.circle.fill").frame(maxWidth: .infinity)
                    }
                    .glassButton(prominent: true)
                } else if canCheckOut {
                    Button { Task { await act(reload) { try await checkOut(to: me) } } } label: {
                        Label("Check out", systemImage: "arrow.up.forward.circle.fill").frame(maxWidth: .infinity)
                    }
                    .glassButton(prominent: true)
                } else if item.allocations.count == 1, let only = item.allocations.first {
                    Button { Task { await act(reload) { try await checkIn(only) } } } label: {
                        Label("Check in from \(item.names[only.userId] ?? "them")", systemImage: "arrow.down.backward.circle.fill").frame(maxWidth: .infinity)
                    }
                    .glassButton(prominent: true)
                }
                if canCheckOut && mine == nil {
                    Button { choosing = true } label: { Image(systemName: "person.crop.circle.badge.plus") }
                        .glassButton()
                        .accessibilityLabel("Check out to someone")
                }
            }
            .controlSize(.large)
            .disabled(busy)
        }
    }

    private func load() async throws -> AssetDetail {
        let api = model.client
        if model.user?.isAdmin == true {
            async let detail = api.get("/api/admin/inventory/assets/\(assetID)/allocations", as: AdminAssetDetail.self)
            async let people = api.get("/api/users", as: [Profile].self)
            let found = try await detail
            let everyone = ((try? await people) ?? []).filter { $0.archived != true }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
            return AssetDetail(asset: found.asset, allocations: found.allocations, allocated: found.allocated,
                               names: Dictionary(everyone.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }), people: everyone)
        }
        let mine = try await api.get("/api/me/inventory/allocations", as: MyAllocations.self)
        return AssetDetail(mine: mine.allocations.first { $0.asset.id == assetID && $0.status == "active" })
    }

    private func checkIn(_ allocation: InventoryAllocation) async throws {
        try await model.client.call("POST", "/api/admin/inventory/allocations/\(allocation.id)/disposition",
                                    ["disposition": "returned", "reason": "Checked in from iOS"],
                                    headers: ["X-Cluster-Confirmation": "RECORD EQUIPMENT DISPOSITION"])
    }

    private func checkOut(to userId: String) async throws {
        var body: [String: Any] = ["userId": userId, "quantity": 1, "reason": "Checked out from iOS"]
        if hasDue { body["dueAt"] = ClusterDate.string(Calendar.current.date(bySettingHour: 17, minute: 0, second: 0, of: due) ?? due) }
        try await model.client.call("POST", "/api/admin/inventory/assets/\(assetID)/allocations", body)
    }

    private func act(_ reload: () async -> Void, _ work: () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do { try await work(); failure = nil; await reload() }
        catch { failure = error.localizedDescription }
    }
}

// MARK: - Approvals

/// Licence and key requests waiting for a second admin.
struct InventoryApprovalsView: View {
    @Environment(AppModel.self) private var model
    @State private var deciding: (request: InventoryRequest, approve: Bool)?
    @State private var reason = ""
    @State private var error: String?

    private struct Loaded { let requests: [InventoryRequest]; let names: [String: String]; let titles: [String: String] }

    var body: some View {
        Loader(load: load) { data, reload in
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                if data.requests.isEmpty { EmptyNote(text: "Nothing waiting") }
                ForEach(data.requests) { request in
                    VStack(alignment: .leading, spacing: 6) {
                        Text("\(Self.operation(request.operation)) for \(data.names[request.userId] ?? "someone")").font(.cHeadline)
                        Text([data.titles[request.targetId], request.expiresAt.map { "Until \(Format.due($0))" },
                              data.names[request.requestedById ?? ""].map { "Asked by \($0)" }].compactMap { $0 }.joined(separator: " · "))
                            .font(.cCaption).foregroundStyle(.secondary)
                        if let why = request.reason?.nonEmpty { Text(why).font(.cFootnote) }
                        if request.requestedById != model.user?.id {
                            HStack {
                                Button("Approve") { reason = ""; deciding = (request, true) }.buttonStyle(.borderedProminent)
                                Button("Decline", role: .destructive) { reason = ""; deciding = (request, false) }.buttonStyle(.bordered)
                            }
                            .padding(.top, 2)
                        } else {
                            Text("Another admin needs to review your request.").font(.cCaption).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .alert(deciding?.approve == true ? "Approve request" : "Decline request",
                   isPresented: Binding(get: { deciding != nil }, set: { if !$0 { deciding = nil } })) {
                TextField("Reason (8+ characters)", text: $reason)
                Button("Cancel", role: .cancel) {}
                Button(deciding?.approve == true ? "Approve" : "Decline") {
                    if let pending = deciding { Task { await decide(pending.request, approve: pending.approve, reload) } }
                }
            } message: { Text("Your reason is kept with the record.") }
        }
        .navigationTitle("Approvals")
        .navigationBarTitleDisplayMode(.inline)
    }

    static func operation(_ value: String) -> String {
        switch value {
        case "seat_issue": "New seat"
        case "seat_extend": "Seat extension"
        case "key_issue": "License key"
        default: value.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func load() async throws -> Loaded {
        struct Requests: Decodable { let requests: [InventoryRequest] }
        struct Assets: Decodable { let assets: [InventoryAsset] }
        let api = model.client
        async let requests = api.get("/api/admin/inventory/access-requests", as: Requests.self)
        async let people = try? api.get("/api/users", as: [Profile].self)
        async let assets = try? api.get("/api/admin/inventory/assets", as: Assets.self)
        let pending = try await requests.requests.filter { $0.status == "pending" }
        let names = Dictionary(((await people) ?? []).map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let titles = Dictionary(((await assets)?.assets ?? []).map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        return Loaded(requests: pending, names: names, titles: titles)
    }

    private func decide(_ request: InventoryRequest, approve: Bool, _ reload: () async -> Void) async {
        guard reason.trimmingCharacters(in: .whitespaces).count >= 8 else { error = "Give a reason of at least 8 characters."; return }
        do {
            try await model.client.call("POST", "/api/admin/inventory/access-requests/\(request.id)/review",
                                        ["decision": approve ? "approved" : "rejected", "reason": reason.trimmingCharacters(in: .whitespaces)])
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }
}
