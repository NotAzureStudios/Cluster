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
                    AssetView(assetID: assetID)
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
