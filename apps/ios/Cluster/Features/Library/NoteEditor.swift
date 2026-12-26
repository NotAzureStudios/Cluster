import SwiftUI
import UIKit

/// Edits a Library note live with everyone else who has it open. Edits are
/// sent as they settle; the server merges them with others' in order, and
/// others' edits are pulled in every few seconds.
struct NoteEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let itemId: String

    @State private var title = ""
    @State private var text = ""
    @State private var serverTitle = ""
    @State private var serverText = ""
    @State private var seq = 0
    @State private var loaded = false
    @State private var readOnly = false
    @State private var reading = false
    @State private var status: String?
    @State private var error: String?
    @State private var sending = false
    @State private var clientId = "ios-" + UUID().uuidString.lowercased()

    private struct Saved: Decodable { let seq: Int }
    private var path: String { "/api/library/\(itemId)/live" }
    private var dirty: Bool { text != serverText || title != serverTitle }

    var body: some View {
        NavigationStack {
            Group {
                if loaded {
                    VStack(alignment: .leading, spacing: 0) {
                        TextField("Title", text: $title)
                            .font(.cTitle)
                            .disabled(readOnly)
                            .padding(.horizontal, 16)
                            .padding(.top, 8)
                            .padding(.bottom, 4)
                        if reading || readOnly {
                            ScrollView {
                                NoteReader(markdown: text.nonEmpty ?? "This note is empty.")
                                    .font(.cCallout)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(16)
                            }
                        } else {
                            NoteTextView(text: $text)
                        }
                    }
                } else if let error {
                    ContentUnavailableView("Couldn't open this note", systemImage: "doc.text", description: Text(error))
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .clusterScreen()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(status ?? "").font(.cCaption).foregroundStyle(.secondary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { Task { await close() } }
                }
                if loaded && !readOnly {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { reading.toggle() } label: { Image(systemName: reading ? "pencil" : "eye") }
                            .accessibilityLabel(reading ? "Edit" : "Preview")
                    }
                }
            }
        }
        .interactiveDismissDisabled(dirty)
        .task { await run() }
        .onDisappear { offline?.noteClosed(itemId) }
    }

    private func run() async {
        do {
            offline?.noteOpened(itemId)
            let snapshot = try await model.client.get(path, as: NoteSnapshot.self)
            title = snapshot.title; serverTitle = snapshot.title
            text = snapshot.text; serverText = snapshot.text
            seq = snapshot.seq
            // Typing from last time that never reached the server, on top of what it has now.
            if let draft = offline?.draft(itemId) {
                text = TextOT.merge(base: draft.base, local: draft.text, server: snapshot.text)
                if draft.title != draft.baseTitle { title = draft.title }
            }
            loaded = true
        } catch {
            self.error = error.localizedDescription
            return
        }
        var idle = 0
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(700))
            if Task.isCancelled { break }
            if dirty && !readOnly { idle = 0; await send() }
            else { idle += 1; if idle % 5 == 0 { await pull() } }
        }
    }

    private func send() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        let sentText = text, sentTitle = title, base = seq
        var body: [String: Any] = ["clientId": clientId, "baseSeq": base]
        if sentText != serverText { body["op"] = TextOT.json(TextOT.diff(serverText, sentText)) }
        if sentTitle != serverTitle { body["title"] = sentTitle }
        status = "Saving…"
        do {
            let saved = try await model.client.call("POST", path, body, as: Saved.self)
            serverTitle = sentTitle
            if saved.seq == base + 1 {
                serverText = sentText
                seq = saved.seq
            } else {
                // Others' edits landed in between: ours is already merged in.
                await pull(base: sentText)
            }
            status = "Saved"
            keep()
        } catch let failure as APIError where failure.status == 409 {
            await pull()
        } catch let failure as APIError where failure.status == 403 {
            readOnly = true
            text = serverText; title = serverTitle
            status = "View only"
            offline?.keep(nil, for: itemId)
        } catch {
            status = "Offline, kept here"
            keep()
        }
    }

    private var offline: OfflineStore? { model.api?.offline }

    /// Keeps what isn't sent yet on this device; once it all is, the note itself.
    private func keep() {
        guard loaded, let offline else { return }
        if dirty {
            offline.keep(OfflineStore.NoteDraft(base: serverText, baseTitle: serverTitle, text: text, title: title), for: itemId)
        } else {
            offline.keep(nil, for: itemId)
            if let data = try? JSONSerialization.data(withJSONObject: ["text": serverText, "title": serverTitle, "seq": seq]) { offline.save(path, data) }
        }
    }

    /// Brings in the server's text, keeping anything typed here since `base`.
    private func pull(base: String? = nil) async {
        guard let snapshot = try? await model.client.fresh(path, as: NoteSnapshot.self) else { return }
        guard snapshot.seq != seq || snapshot.text != serverText || base != nil else { return }
        text = TextOT.merge(base: base ?? serverText, local: text, server: snapshot.text)
        if title == serverTitle { title = snapshot.title }
        serverText = snapshot.text
        serverTitle = snapshot.title
        seq = snapshot.seq
    }

    private func close() async {
        keep()
        if dirty && !readOnly && !model.offline { await send() }
        dismiss()
    }
}

/// A plain text view that keeps the caret in place when others' edits arrive.
private struct NoteTextView: UIViewRepresentable {
    @Binding var text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont(name: "Comfortaa-Medium", size: 16) ?? .preferredFont(forTextStyle: .body))
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 8, left: 12, bottom: 24, right: 12)
        view.keyboardDismissMode = .interactive
        view.alwaysBounceVertical = true
        view.text = text
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        guard view.text != text else { return }
        let old = Array(view.text.utf16), new = Array(text.utf16)
        var start = 0
        while start < min(old.count, new.count), old[start] == new[start] { start += 1 }
        var endOld = old.count, endNew = new.count
        while endOld > start, endNew > start, old[endOld - 1] == new[endNew - 1] { endOld -= 1; endNew -= 1 }
        func shift(_ index: Int) -> Int { index >= endOld ? index + (endNew - endOld) : min(index, max(start, endNew)) }
        let selection = view.selectedRange
        let lower = shift(selection.location), upper = shift(selection.location + selection.length)
        view.text = text
        view.selectedRange = NSRange(location: min(lower, new.count), length: max(0, min(upper, new.count) - min(lower, new.count)))
    }

    func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

    final class Coordinator: NSObject, UITextViewDelegate {
        let text: Binding<String>
        init(text: Binding<String>) { self.text = text }
        func textViewDidChange(_ view: UITextView) { text.wrappedValue = view.text }
    }
}
