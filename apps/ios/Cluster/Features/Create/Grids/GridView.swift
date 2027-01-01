import QuickLook
import SwiftUI

/// A grid opened full-screen: cells, a line to type in, and its sheets.
struct GridView: View {
    @Environment(AppModel.self) private var app
    let itemId: String
    let title: String

    var body: some View { GridScreen(model: GridModel(id: itemId, client: app.client), title: title) }
}

/// A grid that's only for reading, from a packet.
struct GridReadView: View {
    @Environment(AppModel.self) private var app
    let document: [String: Any]
    let title: String

    var body: some View { GridScreen(model: GridModel(reading: document, title: title, client: app.client), title: title) }
}

private struct GridScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State var model: GridModel
    let title: String
    @State private var formatting = false
    @State private var linking = false
    @State private var renaming = false
    @State private var naming: GridState.Sheet?
    @State private var removing: GridState.Sheet?
    @State private var name = ""
    @State private var preview: URL?
    @State private var exporting = false

    var body: some View {
        NavigationStack {
            content
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
                .toolbarBackground(.visible, for: .navigationBar)
        }
        .task { await model.run() }
        .onDisappear { model.finishTyping(); Task { await model.flush() } }
        .onChange(of: app.offline) { _, offline in if !offline { Task { await model.flush() } } }
        .sheet(isPresented: $formatting) { GridFormatView(model: model) }
        .sheet(isPresented: $linking) { ShareLinkSheet(itemId: model.id, title: model.state?.title ?? title) }
        .quickLookPreview($preview)
        .alert("Name", isPresented: $renaming) {
            TextField("Name", text: $name)
            Button("Save") { model.rename(name) }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Sheet name", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }), presenting: naming) { sheet in
            TextField("Name", text: $name)
            Button("Save") { model.rename(sheet: sheet.id, name) }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete \(removing?.name ?? "this sheet")? Formulas that use it will show #REF!.", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { sheet in
            Button("Delete sheet", role: .destructive) { model.delete(sheet: sheet.id) }
        }
        .alert(model.notice ?? "", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {}
    }

    @ViewBuilder private var content: some View {
        if case .failed(let problem) = model.status {
            ContentUnavailableView("Couldn't open this grid", systemImage: "tablecells", description: Text(problem)).clusterScreen()
        } else if model.state == nil {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).clusterScreen()
        } else {
            // Inside the safe area, so row numbers aren't under the camera in landscape.
            GridSurface(model: model, version: model.version, selection: model.selection, anchor: model.anchor, reveal: model.reveal, typing: model.typing != nil)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(spacing: 0) {
                        GridFormulaBar(model: model)
                        if model.typing == nil { sheets }
                    }
                    .background(.bar)
                }
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { model.finishTyping(); dismiss() } }
        ToolbarItem(placement: .principal) {
            Button { name = model.state?.title ?? ""; renaming = true } label: {
                VStack(spacing: 0) {
                    Text(model.state?.title ?? title).font(.cHeadline).lineLimit(1)
                    if let line { Text(line).font(.cCaption).foregroundStyle(.secondary) }
                }
            }
            .buttonStyle(.plain)
            .disabled(!model.canEdit)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if model.canEdit {
                Button("Undo", systemImage: "arrow.uturn.backward") { model.undo() }.disabled(model.state?.canUndo != true)
                Button("Format", systemImage: "textformat") { model.finishTyping(); formatting = true }
            }
            if !model.id.isEmpty { Menu("More", systemImage: "ellipsis.circle") { more } }
        }
    }

    private var line: String? {
        switch model.status {
        case .offline: "Offline, kept here"
        case .readOnly: model.id.isEmpty ? nil : "View only"
        default: nil
        }
    }

    @ViewBuilder private var more: some View {
        if model.canEdit {
            Button("Redo", systemImage: "arrow.uturn.forward") { model.redo() }.disabled(model.state?.canRedo != true)
            Section {
                Menu("Total", systemImage: "sum") {
                    ForEach([("SUM", "Sum"), ("AVERAGE", "Average"), ("COUNT", "Count"), ("MIN", "Smallest"), ("MAX", "Largest")], id: \.0) { name, label in Button(label) { model.total(name) } }
                }
                Button("Sort A to Z", systemImage: "arrow.up.arrow.down") { model.sort(descending: false) }
                Button("Sort Z to A", systemImage: "arrow.up.arrow.down") { model.sort(descending: true) }
            }
            Section {
                Menu("Insert", systemImage: "plus") {
                    Button("Row above") { model.insert("row", after: false) }
                    Button("Row below") { model.insert("row", after: true) }
                    Button("Column before") { model.insert("col", after: false) }
                    Button("Column after") { model.insert("col", after: true) }
                }
                Menu("Keep in view", systemImage: "pin") {
                    let sheet = model.sheet
                    Button("Rows to \(model.selection.r2 + 1)") { model.freeze(rows: model.selection.r2 + 1, cols: sheet?.frozenCols ?? 0) }
                    Button("Columns to \(GridAddress.column(model.selection.c2))") { model.freeze(rows: sheet?.frozenRows ?? 0, cols: model.selection.c2 + 1) }
                    if (sheet?.frozenRows ?? 0) + (sheet?.frozenCols ?? 0) > 0 { Button("Nothing") { model.freeze(rows: 0, cols: 0) } }
                }
            }
        }
        Section {
            Button("Share link", systemImage: "link") { linking = true }
            Button("Excel file", systemImage: "square.and.arrow.up") { Task { await export() } }.disabled(exporting)
        }
    }

    private var sheets: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(model.state?.sheets ?? []) { sheet in
                    let on = sheet.id == model.sheet?.id
                    Button { model.open(sheet: sheet.id) } label: {
                        Text(sheet.name).font(.cFootnote).fontWeight(on ? .bold : .medium)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 36)
                            .background(on ? Color.clusterAccent.opacity(0.22) : .clear, in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .contextMenu {
                        if model.canEdit {
                            Button("Rename", systemImage: "pencil") { name = sheet.name; naming = sheet }
                            Button("Duplicate", systemImage: "plus.square.on.square") { model.addSheet(copying: sheet.id) }
                            if (model.state?.sheets.count ?? 0) > 1 { Button("Delete", systemImage: "trash", role: .destructive) { removing = sheet } }
                        }
                    }
                }
                if model.canEdit {
                    Button { model.addSheet() } label: { Image(systemName: "plus").frame(width: 44, height: 36) }.accessibilityLabel("Add a sheet")
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
        }
    }

    private func export() async {
        exporting = true
        defer { exporting = false }
        await model.flush()
        do { preview = try await app.client.download("/api/library/\(model.id)/grid/export.xlsx", fileName: "\((model.state?.title ?? "Grid").replacingOccurrences(of: "/", with: "-")).xlsx") }
        catch { model.notice = error.localizedDescription }
    }
}

/// What the selected cell holds, and where it's typed.
private struct GridFormulaBar: View {
    @Bindable var model: GridModel
    @FocusState private var focused: Bool
    private static let functions: [GridFunction] = Engine.read("gridFunctions") ?? []

    var body: some View {
        VStack(spacing: 6) {
            if model.typing != nil {
                if !suggestions.isEmpty { functionRow }
                entry
                keys
            } else {
                Button { model.startTyping() } label: { resting }.buttonStyle(.plain).disabled(!model.canEdit || !model.selection.single)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .onChange(of: model.typing != nil) { _, typing in focused = typing }
    }

    @ViewBuilder private var resting: some View {
        HStack(spacing: 10) {
            if model.selection.single {
                Text(GridAddress.name(model.anchor)).font(.cCaption).foregroundStyle(.secondary)
                let raw = model.active?.raw ?? ""
                Text(raw.isEmpty ? (model.canEdit ? "Tap to type" : "Empty") : raw).font(.system(size: 15, design: raw.hasPrefix("=") ? .monospaced : .default)).foregroundStyle(raw.isEmpty ? .secondary : .primary).lineLimit(1)
                Spacer(minLength: 0)
                if model.canEdit { Image(systemName: "keyboard").foregroundStyle(Color.clusterAccent) }
            } else if let summary = model.summary {
                Text(summary.label).font(.cCaption).foregroundStyle(.secondary)
                Spacer(minLength: 0)
                if summary.numbers > 0 {
                    fact("Sum", summary.sum)
                    fact("Average", summary.average)
                }
                fact("Count", Double(summary.filled))
            }
        }
        .frame(minHeight: 34)
        .contentShape(Rectangle())
    }

    private func fact(_ label: String, _ value: Double) -> some View {
        VStack(alignment: .trailing, spacing: 0) {
            Text(label).font(.cCaption).foregroundStyle(.secondary)
            Text(value.formatted(.number.precision(.significantDigits(1...9)))).font(.cFootnote).monospacedDigit()
        }
    }

    private var entry: some View {
        HStack(spacing: 8) {
            Button { model.typing = nil } label: { Image(systemName: "xmark.circle.fill").font(.system(size: 22)) }
                .buttonStyle(.plain).foregroundStyle(.secondary).accessibilityLabel("Cancel")
            TextField(GridAddress.name(model.anchor), text: Binding(get: { model.typing ?? "" }, set: { if model.typing != nil { model.typing = $0 } }))
                .font(.system(size: 16, design: .monospaced))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.next)
                .focused($focused)
                .onSubmit { model.finishTyping(down: 1); model.startTyping(); focused = true }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .accessibilityIdentifier("Cell text")
            Button { model.finishTyping() } label: { Image(systemName: "checkmark.circle.fill").font(.system(size: 26)) }
                .buttonStyle(.plain).foregroundStyle(Color.clusterAccent).accessibilityLabel("Done")
        }
        .onAppear { focused = true }
    }

    private var keys: some View {
        HStack(spacing: 5) {
            ForEach(["=", "(", ")", ":", ",", "+", "-", "*", "/"], id: \.self) { key in
                Button(key) { model.typing = (model.typing ?? "") + key }.buttonStyle(GridKeyStyle())
            }
            Button { model.finishTyping(right: 1); model.startTyping() } label: { Image(systemName: "arrow.right.to.line") }.buttonStyle(GridKeyStyle()).accessibilityLabel("Next column")
        }
    }

    /// The function name being typed at the end of a formula.
    private var word: String? {
        guard let text = model.typing, text.hasPrefix("="), let found = text.range(of: #"[A-Za-z]+$"#, options: .regularExpression) else { return nil }
        return String(text[found]).uppercased()
    }
    private var suggestions: [GridFunction] {
        guard let word else { return [] }
        return Array(Self.functions.filter { $0.name.hasPrefix(word) && $0.name != word }.prefix(6))
    }
    private var functionRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(suggestions) { function in
                    Button { model.typing = String((model.typing ?? "").dropLast(word?.count ?? 0)) + function.name + "(" } label: {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(function.name).font(.system(size: 13, weight: .semibold, design: .monospaced))
                            Text(function.about).font(.cCaption).foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

private struct GridKeyStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 17, weight: .medium, design: .monospaced))
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(Color(.tertiarySystemFill).opacity(configuration.isPressed ? 0.4 : 1), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

/// How the selected cells look.
private struct GridFormatView: View {
    @Environment(\.dismiss) private var dismiss
    let model: GridModel
    @State private var palette: [String] = []
    @Environment(AppModel.self) private var app

    private static let fills = ["#f3f4f6", "#fee2e2", "#ffedd5", "#fef9c3", "#dcfce7", "#cffafe", "#dbeafe", "#ede9fe", "#fce7f3", "#9ca3af", "#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#111827"]
    private static let formats = [("general", "Automatic"), ("number", "1,234.50"), ("currency", "$1,234.50"), ("percent", "12%"), ("date", "2026-12-27"), ("text", "Plain text")]
    private var style: GridStyle { model.active?.style ?? GridStyle() }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 6) {
                        toggle("bold", "b", style.b); toggle("italic", "i", style.i); toggle("underline", "u", style.u); toggle("strikethrough", "s", style.s)
                        Divider()
                        align("text.alignleft", "left"); align("text.aligncenter", "center"); align("text.alignright", "right")
                    }
                    Stepper("Size \(Int(style.size ?? 13))", value: Binding(get: { style.size ?? 13 }, set: { model.style(["size": $0]) }), in: 8...48, step: 1)
                    Toggle("Wrap text", isOn: Binding(get: { style.wrap == true }, set: { model.style(["wrap": $0 ? true : NSNull() as Any]) }))
                }
                Section("Number") {
                    Picker("Shown as", selection: Binding(get: { model.active?.format ?? "general" }, set: { model.style(["fmt": $0]) })) {
                        ForEach(Self.formats, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    Stepper("Decimals \(style.dp.map(String.init) ?? "auto")", onIncrement: { model.style(["dp": min(10, (style.dp ?? 2) + (style.dp == nil ? 0 : 1))]) }, onDecrement: { model.style(["dp": style.dp.map { $0 == 0 ? NSNull() as Any : $0 - 1 } ?? 0]) })
                }
                Section("Fill") { swatches(style.fill, "fill") }
                Section("Text color") { swatches(style.color, "color") }
                Section {
                    Picker("Borders", selection: Binding(get: { style.bd ?? "" }, set: { model.style(["bd": $0.isEmpty ? NSNull() : $0 as Any]) })) {
                        Text("None").tag("")
                        Text("All").tag("trbl")
                        Text("Above").tag("t")
                        Text("Below").tag("b")
                        if let edges = style.bd, !["", "trbl", "t", "b"].contains(edges) { Text("Some").tag(edges) }
                    }
                    Button("Clear formatting", role: .destructive) { model.clear("formats") }
                }
            }
            .navigationTitle("Format")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        .task { palette = await Palette.colors(app.client) }
    }

    private func toggle(_ symbol: String, _ key: String, _ on: Bool?) -> some View { square(symbol, on == true) { model.style([key: on == true ? NSNull() : true as Any]) } }
    private func align(_ symbol: String, _ value: String) -> some View { square(symbol, style.h == value) { model.style(["h": style.h == value ? NSNull() : value as Any]) } }
    private func square(_ symbol: String, _ on: Bool, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Image(systemName: symbol).frame(maxWidth: .infinity, minHeight: 36)
                .background(on ? Color.clusterAccent.opacity(0.28) : Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(symbol.replacingOccurrences(of: "text.align", with: "Align "))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func swatches(_ current: String?, _ key: String) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Button { model.style([key: NSNull()]) } label: { Image(systemName: "circle.slash").font(.system(size: 26, weight: .light)).foregroundStyle(.secondary) }.accessibilityLabel("None")
                ForEach(palette + Self.fills.filter { !palette.contains($0) }, id: \.self) { hex in
                    Button { model.style([key: hex]) } label: {
                        Circle().fill(Color(hex: hex) ?? .gray).frame(width: 28, height: 28)
                            .overlay(Circle().strokeBorder(current == hex ? Color.clusterAccent : Color.secondary.opacity(0.35), lineWidth: current == hex ? 3 : 1))
                    }
                    .accessibilityLabel("Color \(hex)")
                }
            }
            .buttonStyle(.plain)
            .padding(.vertical, 4)
        }
    }
}
