import SwiftUI

/// Whether an item can be checked out right now.
enum AssetStatus {
    case available, out, retired

    init(_ asset: InventoryAsset) {
        if asset.status != "active" { self = .retired }
        else if let available = asset.available { self = available > 0 ? .available : .out }
        else { self = (asset.allocated ?? 0) >= (asset.capacity ?? 1) ? .out : .available }
    }

    var label: String { switch self { case .available: "Available"; case .out: "Checked out"; case .retired: "Retired" } }
    var color: Color { switch self { case .available: .green; case .out: .orange; case .retired: .gray } }
}

/// The big Scan button at the top of Inventory.
struct ScanHero: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: "qrcode.viewfinder")
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 54, height: 54)
                    .background(Color.clusterAccent.gradient, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text("Scan a label").font(.cHeadline).foregroundStyle(.primary)
                    Text("Check gear in and out, or look anything up").font(.cCaption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(14)
            .clusterGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Scan a label")
    }
}

/// Studio totals for admins.
struct InventoryStats: View {
    let assets: [InventoryAsset]
    var body: some View {
        let active = assets.filter { $0.status == "active" }
        let out = active.filter { AssetStatus($0) == .out }.count
        let units = active.reduce(0) { $0 + ($1.capacity ?? 1) }
        let inUse = active.reduce(0) { $0 + ($1.allocated ?? 0) }
        HStack(spacing: 8) {
            tile("\(active.count)", "Items", .clusterAccent)
            tile("\(out)", "All out", out > 0 ? .orange : .secondary)
            tile(units == 0 ? "–" : "\(Int((Double(inUse) / Double(units) * 100).rounded()))%", "In use", .purple)
        }
    }
    private func tile(_ value: String, _ label: String, _ tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(Brand.font(22, .bold)).foregroundStyle(tint).monospacedDigit()
            Text(label).font(.cCaption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .clusterGlass(in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// One item in the catalogue grid.
struct AssetCard: View {
    let asset: InventoryAsset
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            AssetThumb(asset: asset)
                .frame(maxWidth: .infinity)
                .frame(height: 92)
            VStack(alignment: .leading, spacing: 3) {
                Text(asset.title).font(Brand.font(14, .bold)).foregroundStyle(.primary).lineLimit(2, reservesSpace: true)
                Text(asset.reference?.nonEmpty ?? asset.provider?.nonEmpty ?? asset.kind.capitalized).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                HStack(spacing: 4) {
                    Circle().fill(AssetStatus(asset).color).frame(width: 7, height: 7)
                    Text(capacityLabel).font(.cCaption).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 4)
        }
        .padding(8)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .combine)
    }
    private var capacityLabel: String {
        guard let capacity = asset.capacity, capacity > 1 else { return AssetStatus(asset).label }
        return "\(asset.available ?? 0) of \(capacity) free"
    }
}
