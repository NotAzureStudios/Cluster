import SwiftUI

/// Above the tabs while the server can't be reached, or when something didn't save.
struct OfflineBar: View {
    @Environment(AppModel.self) private var model
    @State private var open = false

    var body: some View {
        let refused = model.waiting.filter { $0.problem != nil }.count
        if model.offline || refused > 0 {
            Button { open = true } label: {
                HStack(spacing: 6) {
                    Image(systemName: model.offline ? "wifi.slash" : "exclamationmark.triangle.fill")
                    Text(model.offline ? "Offline" : refused == 1 ? "1 change didn't save" : "\(refused) changes didn't save")
                    if model.offline, !model.waiting.isEmpty { Text("· \(model.waiting.count) waiting") }
                    if !model.waiting.isEmpty { Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary) }
                }
                .font(.cSubhead.weight(.medium))
                .foregroundStyle(model.offline ? Color.primary : Color.orange)
                .padding(.horizontal, 14)
                .frame(minHeight: 34)
                .clusterGlass(in: Capsule(), tint: model.offline ? nil : .orange.opacity(0.3))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            // Nothing to show while offline with nothing waiting.
            .allowsHitTesting(!model.waiting.isEmpty)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 4)
            .transition(.move(edge: .top).combined(with: .opacity))
            .sheet(isPresented: $open) { WaitingChanges() }
        }
    }
}

private struct WaitingChanges: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(model.waiting) { row in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(row.title).font(.cBody).lineLimit(2)
                        Text(row.problem ?? Format.relative(row.at)).font(.cCaption).foregroundStyle(row.problem == nil ? Color.secondary : Color.orange)
                    }
                    .swipeActions {
                        Button("Discard", role: .destructive) { model.discard(row) }
                    }
                }
            }
            .overlay { if model.waiting.isEmpty { EmptyNote(text: "Everything is sent") } }
            .navigationTitle("Waiting to send")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
