import SwiftUI

struct RequestsView: View {
    @Environment(AppModel.self) private var model
    @State private var filter = "active"

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio/portal-requests?status=all", as: PortalRequestList.self).requests }) { requests, _ in
            let shown = filter == "all" ? requests : requests.filter { !["resolved", "closed"].contains($0.status) }
            List {
                Picker("Show", selection: $filter) {
                    Text("Active").tag("active")
                    Text("All").tag("all")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                if shown.isEmpty { EmptyNote(text: "No requests") }
                ForEach(shown) { request in
                    NavigationLink(value: Route.request(id: request.id)) { RequestRow(request: request) }
                }
            }
        }
        .navigationTitle("Requests")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct RequestRow: View {
    let request: PortalRequestRow
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(request.awaitingStudio && !["resolved", "closed"].contains(request.status) ? Color.clusterAccent : Color.clear)
                .frame(width: 8, height: 8)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(request.title).font(.cHeadline).lineLimit(1)
                    Spacer()
                    Text(Format.relative(request.lastActivityAt)).font(.cCaption).foregroundStyle(.secondary)
                }
                if let preview = request.preview?.nonEmpty {
                    Text(preview).font(.cFootnote).foregroundStyle(.secondary).lineLimit(2)
                }
                HStack(spacing: 6) {
                    Pill(text: request.audience == "client" ? "Client" : "Player", color: .secondary)
                    Pill(text: request.kind.capitalized, color: .secondary)
                    Pill(text: RequestStatus.label(request.status))
                    if let contact = request.contactName { Text(contact).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
                }
            }
        }
        .padding(.vertical, 2)
    }
}

struct RequestDetailView: View {
    @Environment(AppModel.self) private var model
    let requestId: String
    @State private var error: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio/portal-requests/\(requestId)", as: PortalRequestDetail.self) }) { request, reload in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(request.title).font(.cTitle)
                        Text([request.code, request.contactName, request.contactEmail].compactMap { $0 }.joined(separator: " · "))
                            .font(.cCaption)
                            .foregroundStyle(.secondary)
                        if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    }
                    MessageBubble(author: request.contactName ?? "Requester", text: request.body, date: request.createdAt, fromStudio: false)
                    ForEach(request.messages) { message in
                        MessageBubble(author: message.author ?? (message.fromStudio ? "Studio" : "Requester"), text: message.body, date: message.createdAt, fromStudio: message.fromStudio)
                    }
                }
                .padding()
            }
            .defaultScrollAnchor(.bottom)
            .safeAreaInset(edge: .bottom) {
                Composer(placeholder: "Reply") { text in
                    try await model.client.call("POST", "/api/studio/portal-requests/\(requestId)/messages", ["body": text])
                    await reload()
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Picker("Status", selection: Binding(get: { request.status }, set: { status in
                            Task {
                                do {
                                    try await model.client.call("PATCH", "/api/studio/portal-requests/\(requestId)", ["status": status])
                                    error = nil
                                } catch {
                                    self.error = error.localizedDescription
                                }
                                await reload()
                            }
                        })) {
                            ForEach(RequestStatus.allCases) { Text($0.label).tag($0.rawValue) }
                        }
                    } label: {
                        Pill(text: RequestStatus.label(request.status))
                    }
                }
            }
        }
        .navigationTitle("Request")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct MessageBubble: View {
    let author: String
    let text: String
    let date: Date?
    let fromStudio: Bool

    var body: some View {
        VStack(alignment: fromStudio ? .trailing : .leading, spacing: 3) {
            Text("\(author) · \(Format.relative(date))").font(.cCaption).foregroundStyle(.secondary)
            Text(Format.markdown(text))
                .font(.cCallout)
                .padding(10)
                .foregroundStyle(fromStudio ? Color.white : Color.primary)
                .background(fromStudio ? Color.clusterAccent : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .frame(maxWidth: .infinity, alignment: fromStudio ? .trailing : .leading)
        .padding(fromStudio ? .leading : .trailing, 40)
    }
}
