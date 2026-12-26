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
                }
                .font(.cCaption)
                .foregroundStyle(model.offline ? Color.secondary : Color.orange)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(model.waiting.isEmpty)
            .background(Color(.systemBackground))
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
