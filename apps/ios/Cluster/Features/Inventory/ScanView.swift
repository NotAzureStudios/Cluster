import SwiftUI
import VisionKit

/// Scans an inventory label and opens that item. Labels are QR codes of
/// `<server>/#inventory/assets/<id>`, printed from Inventory on the web.
struct ScanView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var assetID: String?
    @State private var notice: String?

    var body: some View {
        NavigationStack {
            Group {
                if let assetID {
                    ScannedAssetView(assetID: assetID)
                } else if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                    QRScanner { payload in
                        if let id = InventoryLabel.assetID(from: payload) { assetID = id } else { notice = "That isn't a Cluster label" }
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .bottom) {
                        Text(notice ?? "Point at an inventory label")
                            .font(.cFootnote)
                            .padding(.horizontal, 14).padding(.vertical, 8)
                            .background(.ultraThinMaterial, in: Capsule())
                            .padding(.bottom, 32)
                    }
                } else {
                    ContentUnavailableView("Camera unavailable", systemImage: "camera",
                                           description: Text("Allow camera access for Cluster in Settings."))
                }
            }
            .navigationTitle(assetID == nil ? "Scan" : "Item")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if assetID != nil {
                    ToolbarItem(placement: .topBarLeading) { Button("Scan again") { assetID = nil; notice = nil } }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}

enum InventoryLabel {
    /// The asset ID in a label's URL, or nil for anything else.
    static func assetID(from payload: String) -> String? {
        guard let range = payload.range(of: "#inventory/assets/") else { return nil }
        let raw = payload[range.upperBound...].split(separator: "/").first.map(String.init) ?? ""
        let id = raw.removingPercentEncoding ?? raw
        return id.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil ? id : nil
    }
}

private struct QRScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                                isHighFrameRateTrackingEnabled: false, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) { scanner.stopScanning() }

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                guard let payload = code.payloadStringValue else { continue }
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                onCode(payload)
                return
            }
        }
    }
}

// MARK: - Scanned item

struct InventoryAsset: Decodable {
    let id: String
    let title: String
    let kind: String
    let provider: String?
    let reference: String?
    let location: String?
    let capacity: Int
    let status: String

    var isEquipment: Bool { kind == "physical" || kind == "equipment" }
}

struct InventoryAllocation: Decodable, Identifiable {
    let id: String
    let userId: String
    let quantity: Int
    let dueAt: Date?
}

private struct AdminAssetDetail: Decodable {
    let asset: InventoryAsset
    let allocations: [InventoryAllocation]
    let allocated: Int
}

private struct MyAllocations: Decodable {
    struct Row: Decodable {
        let id: String
        let status: String
        let dueAt: Date?
        let asset: Asset
    }
    struct Asset: Decodable { let id: String; let title: String; let kind: String }
    let allocations: [Row]
}

private struct ScannedItem {
    var asset: InventoryAsset?
    var allocations: [InventoryAllocation] = []
    var allocated = 0
    var names: [String: String] = [:]
    /// Non-admins only see their own checkout.
    var mine: MyAllocations.Row?
    var title: String { asset?.title ?? mine?.asset.title ?? "Unknown item" }
}

struct ScannedAssetView: View {
    @Environment(AppModel.self) private var model
    let assetID: String
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        Loader(load: load) { item, reload in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title).font(.cTitle)
                        if let asset = item.asset {
                            Text([asset.kind.capitalized, asset.provider, asset.reference, asset.location].compactMap { $0?.nonEmpty }.joined(separator: " · "))
                                .font(.cFootnote).foregroundStyle(.secondary)
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                if model.user?.isAdmin == true, let asset = item.asset {
                    Section("Checked out · \(item.allocated) of \(asset.capacity)") {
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
                    if asset.isEquipment, asset.status == "active", item.allocated < asset.capacity,
                       let me = model.user?.id, !item.allocations.contains(where: { $0.userId == me }) {
                        Button { Task { await act(reload) { try await checkOutToMe(me) } } } label: {
                            Label("Check out to me", systemImage: "arrow.up.forward.circle")
                        }
                        .disabled(busy)
                    }
                } else if let mine = item.mine {
                    Section {
                        LabeledContent("You have this", value: mine.dueAt.map { "Due \(Format.due($0))" } ?? "No due date")
                    }
                } else {
                    EmptyNote(text: "This item isn't checked out to you")
                }
                if let failure { Text(failure).font(.cFootnote).foregroundStyle(.red).listRowBackground(Color.clear) }
                if let base = model.api?.baseURL, let url = URL(string: "\(base.absoluteString)/#inventory/assets/\(assetID)") {
                    Link(destination: url) { Label("Open in Cluster", systemImage: "safari") }
                }
            }
        }
    }

    private func load() async throws -> ScannedItem {
        let api = model.client
        if model.user?.isAdmin == true {
            async let detail = api.get("/api/admin/inventory/assets/\(assetID)/allocations", as: AdminAssetDetail.self)
            async let people = api.get("/api/users", as: [Profile].self)
            let found = try await detail
            let everyone = (try? await people) ?? []
            return ScannedItem(asset: found.asset, allocations: found.allocations, allocated: found.allocated,
                               names: Dictionary(everyone.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }))
        }
        let mine = try await api.get("/api/me/inventory/allocations", as: MyAllocations.self)
        return ScannedItem(mine: mine.allocations.first { $0.asset.id == assetID && $0.status == "active" })
    }

    private func checkIn(_ allocation: InventoryAllocation) async throws {
        try await model.client.call("POST", "/api/admin/inventory/allocations/\(allocation.id)/disposition",
                                    ["disposition": "returned", "reason": "Checked in by scan"],
                                    headers: ["X-Cluster-Confirmation": "RECORD EQUIPMENT DISPOSITION"])
    }

    private func checkOutToMe(_ userId: String) async throws {
        try await model.client.call("POST", "/api/admin/inventory/assets/\(assetID)/allocations",
                                    ["userId": userId, "quantity": 1, "reason": "Checked out by scan"])
    }

    private func act(_ reload: () async -> Void, _ work: () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do { try await work(); failure = nil; await reload() }
        catch { failure = error.localizedDescription }
    }
}
