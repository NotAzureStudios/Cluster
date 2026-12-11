import AVFoundation
import SwiftUI
import VisionKit

/// Scans inventory labels one after another. Each hit slides up a card with
/// the item and its main action (check in or out), so a pile of gear can be
/// processed without leaving the camera. Cluster labels are QR codes of
/// `<server>/#inventory/assets/<id>`; admins can also scan a maker's barcode
/// or serial that matches an item's reference.
struct ScanView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var current: String?
    @State private var history: [String] = []
    @State private var notice: String?
    @State private var torch = false
    @State private var typing = false
    @State private var typed = ""
    @State private var catalogue: [InventoryAsset]?
    @State private var lastPayload: (String, Date)?

    var body: some View {
        NavigationStack {
            ZStack {
                if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                    CodeScanner { payload in Task { await handle(payload) } }
                        .ignoresSafeArea()
                    Reticle().allowsHitTesting(false)
                } else {
                    ContentUnavailableView("Camera unavailable", systemImage: "camera",
                                           description: Text("Allow camera access for Cluster in Settings, or type a code."))
                }
            }
            .safeAreaInset(edge: .bottom) { panel }
            .navigationTitle("Scan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { setTorch(false); dismiss() } }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { typing = true } label: { Image(systemName: "keyboard") }.accessibilityLabel("Type a code")
                    if AVCaptureDevice.default(for: .video)?.hasTorch == true {
                        Button { setTorch(!torch) } label: { Image(systemName: torch ? "flashlight.on.fill" : "flashlight.off.fill") }
                            .accessibilityLabel(torch ? "Turn off light" : "Turn on light")
                    }
                }
            }
            .alert("Type a code", isPresented: $typing) {
                TextField("Reference or label", text: $typed).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Button("Cancel", role: .cancel) { typed = "" }
                Button("Find") { let code = typed; typed = ""; Task { await handle(code, typed: true) } }
            }
            .navigationDestination(for: Route.self) { RouteView(route: $0) }
        }
    }

    private var panel: some View {
        VStack(spacing: 10) {
            if let current {
                ScannedCard(assetID: current) { self.current = nil }
                    .id(current)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            } else {
                Text(notice ?? "Point at a label")
                    .font(.cFootnote)
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    .clusterGlass(in: Capsule())
            }
            if history.count > 1 {
                Text("\(history.count) scanned").font(.cCaption).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal)
        .padding(.bottom, 8)
        .animation(.spring(duration: 0.35), value: current)
    }

    private func handle(_ payload: String, typed: Bool = false) async {
        // The camera reports the same code many times a second.
        if !typed, let last = lastPayload, last.0 == payload, Date.now.timeIntervalSince(last.1) < 3 { return }
        lastPayload = (payload, .now)
        var id = InventoryLabel.assetID(from: payload)
        if id == nil { id = await byReference(payload) }
        guard let id else {
            notice = model.user?.isAdmin == true ? "No item matches \(payload.prefix(40))" : "That isn't a Cluster label"
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            return
        }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        notice = nil
        current = id
        if history.last != id { history.append(id) }
    }

    /// A maker's barcode or serial that matches an item's reference (admins).
    private func byReference(_ code: String) async -> String? {
        guard model.user?.isAdmin == true else { return nil }
        if catalogue == nil {
            struct Assets: Decodable { let assets: [InventoryAsset] }
            catalogue = (try? await model.client.get("/api/admin/inventory/assets", as: Assets.self))?.assets ?? []
        }
        let wanted = code.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return catalogue?.first { $0.reference?.lowercased() == wanted || $0.title.lowercased() == wanted }?.id
    }

    private func setTorch(_ on: Bool) {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch, (try? device.lockForConfiguration()) != nil else { return }
        device.torchMode = on ? .on : .off
        device.unlockForConfiguration()
        torch = on
    }
}

/// Corner brackets that frame where to hold the label.
private struct Reticle: View {
    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height) * 0.62
            let length: CGFloat = 34
            Path { path in
                let rect = CGRect(x: (proxy.size.width - side) / 2, y: (proxy.size.height - side) / 2 - 40, width: side, height: side)
                for (corner, dx, dy) in [(CGPoint(x: rect.minX, y: rect.minY), 1.0, 1.0), (CGPoint(x: rect.maxX, y: rect.minY), -1.0, 1.0),
                                         (CGPoint(x: rect.minX, y: rect.maxY), 1.0, -1.0), (CGPoint(x: rect.maxX, y: rect.maxY), -1.0, -1.0)] {
                    path.move(to: CGPoint(x: corner.x, y: corner.y + dy * length))
                    path.addLine(to: corner)
                    path.addLine(to: CGPoint(x: corner.x + dx * length, y: corner.y))
                }
            }
            .stroke(Color.white.opacity(0.9), style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
            .shadow(color: .black.opacity(0.3), radius: 6)
        }
    }
}

/// The scanned item with its main action, over the camera.
private struct ScannedCard: View {
    @Environment(AppModel.self) private var model
    let assetID: String
    let close: () -> Void
    @State private var asset: InventoryAsset?
    @State private var allocations: [InventoryAllocation] = []
    @State private var mine: MyAllocation?
    @State private var busy = false
    @State private var message: String?
    @State private var failed = false

    private struct AdminDetail: Decodable { let asset: InventoryAsset; let allocations: [InventoryAllocation]; let allocated: Int }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                if let asset {
                    AssetThumb(asset: asset).frame(width: 52, height: 52)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(asset.title).font(.cHeadline).lineLimit(1)
                        Text(message ?? [asset.reference, asset.location].compactMap { $0?.nonEmpty }.joined(separator: " · "))
                            .font(.cCaption).foregroundStyle(failed ? .red : .secondary).lineLimit(2)
                    }
                    Spacer(minLength: 4)
                    NavigationLink(value: Route.asset(id: assetID)) { Image(systemName: "info.circle").font(.title3) }
                        .accessibilityLabel("Details")
                } else if failed {
                    Label(message ?? "Couldn't open this item", systemImage: "exclamationmark.triangle").font(.cFootnote)
                    Spacer()
                } else {
                    ProgressView()
                    Text("Looking it up…").font(.cFootnote).foregroundStyle(.secondary)
                    Spacer()
                }
                Button(action: close) { Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(.secondary) }
                    .buttonStyle(.plain).accessibilityLabel("Close")
            }
            action
        }
        .padding(14)
        .clusterGlass(in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .task { await load() }
    }

    @ViewBuilder
    private var action: some View {
        if let asset, model.user?.isAdmin == true, asset.isEquipment, asset.status == "active", let me = model.user?.id {
            let held = allocations.first { $0.userId == me } ?? (allocations.count == 1 ? allocations.first : nil)
            if let held {
                Button { Task { await run("Checked in") { try await checkIn(held) } } } label: {
                    Label("Check in", systemImage: "arrow.down.backward.circle.fill").frame(maxWidth: .infinity)
                }
                .glassButton(prominent: true).controlSize(.large).disabled(busy)
            } else if allocations.count < (asset.capacity ?? 1) {
                Button { Task { await run("Checked out to you") { try await checkOut(me) } } } label: {
                    Label("Check out to me", systemImage: "arrow.up.forward.circle.fill").frame(maxWidth: .infinity)
                }
                .glassButton(prominent: true).controlSize(.large).disabled(busy)
            }
        } else if asset != nil, model.user?.isAdmin != true {
            Label(mine == nil ? "Not checked out to you" : mine?.dueAt.map { "Yours · due \(Format.due($0))" } ?? "Checked out to you",
                  systemImage: mine == nil ? "person.slash" : "checkmark.circle.fill")
                .font(.cFootnote).foregroundStyle(mine == nil ? Color.secondary : .green)
        }
    }

    private func load() async {
        do {
            if model.user?.isAdmin == true {
                let detail = try await model.client.get("/api/admin/inventory/assets/\(assetID)/allocations", as: AdminDetail.self)
                asset = detail.asset
                allocations = detail.allocations
            } else {
                mine = try await model.client.get("/api/me/inventory/allocations", as: MyAllocations.self).allocations.first { $0.asset.id == assetID && $0.status == "active" }
                asset = mine?.asset
                if asset == nil { failed = true; message = "This item isn't checked out to you." }
            }
        } catch {
            failed = true
            message = error.localizedDescription
        }
    }

    private func run(_ done: String, _ work: () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do {
            try await work()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            await load()
            failed = false
            message = done
        } catch {
            failed = true
            message = error.localizedDescription
        }
    }

    private func checkIn(_ allocation: InventoryAllocation) async throws {
        try await model.client.call("POST", "/api/admin/inventory/allocations/\(allocation.id)/disposition",
                                    ["disposition": "returned", "reason": "Checked in by scan"],
                                    headers: ["X-Cluster-Confirmation": "RECORD EQUIPMENT DISPOSITION"])
    }

    private func checkOut(_ userId: String) async throws {
        try await model.client.call("POST", "/api/admin/inventory/assets/\(assetID)/allocations", ["userId": userId, "quantity": 1, "reason": "Checked out by scan"])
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

/// QR labels plus common product barcodes and Data Matrix serial tags.
private struct CodeScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr, .dataMatrix, .code128, .code39, .ean13, .ean8, .upce])],
                                                qualityLevel: .balanced, recognizesMultipleItems: false,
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
                onCode(payload)
                return
            }
        }
    }
}
