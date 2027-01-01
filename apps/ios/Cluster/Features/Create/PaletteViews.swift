import SwiftUI

/// A set of colors: the studio's, your own, a project's, or one someone made.
struct Palette: Decodable, Identifiable {
    struct Swatch: Codable, Hashable { var hex: String; var name: String }
    struct Body: Decodable { let colors: [Swatch]; let projectIds: [String]; let studio: Bool?; let personal: Bool? }
    let id: String
    let title: String
    let revision: Int?
    let palette: Body
    let canEdit: Bool?

    private struct Page: Decodable { let palettes: [Palette] }
    static func all(_ client: ClusterAPI) async -> [Palette] { (try? await client.get("/api/library/palettes", as: Page.self).palettes) ?? [] }
    /// The studio's and your own colors, for every place a color is picked.
    static func colors(_ client: ClusterAPI) async -> [String] {
        var seen = Set<String>()
        return await all(client).flatMap { $0.palette.colors.map(\.hex) }.filter { seen.insert($0).inserted }.prefix(40).map { $0 }
    }
}

/// A dot of color that opens the colors to pick from.
struct ColorMenu: View {
    @Environment(AppModel.self) private var model
    let current: String?
    var theme: [String] = []
    let pick: (String?) -> Void
    @State private var open = false
    @State private var studio: [String] = []
    private static let basics = ["#ffffff", "#111827", "#9ca3af", "#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#57c1ff"]

    var body: some View {
        Button { open = true } label: {
            Circle().fill(Color(hex: current) ?? .clear)
                .overlay { if current == nil { Image(systemName: "paintpalette").font(.system(size: 15)) } }
                .overlay(Circle().strokeBorder(Color.secondary.opacity(0.4), lineWidth: 1))
                .frame(width: 28, height: 28).frame(width: 42, height: 38)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Color")
        .popover(isPresented: $open) {
            VStack(alignment: .leading, spacing: 12) {
                if !theme.isEmpty { row("Theme", theme) }
                if !studio.isEmpty { row("Studio", Array(studio.prefix(18))) }
                row("Basics", Self.basics)
                HStack {
                    ColorPicker("Any color", selection: Binding(get: { Color(hex: current) ?? .white }, set: { pick(UIColor($0).hex) }), supportsOpacity: false).font(.cFootnote)
                    Spacer()
                    Button("Default") { pick(nil); open = false }.font(.cFootnote)
                }
            }
            .padding(16)
            .frame(width: 272)
            .presentationCompactAdaptation(.popover)
            .task { studio = await Palette.colors(model.client) }
        }
    }

    private func row(_ title: String, _ colors: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.cCaption).foregroundStyle(.secondary)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 6), spacing: 8) {
                ForEach(Array(colors.enumerated()), id: \.offset) { _, hex in
                    Button { pick(hex); open = false } label: {
                        Circle().fill(Color(hex: hex) ?? .gray).frame(width: 30, height: 30)
                            .overlay(Circle().strokeBorder(current == hex ? Color.clusterAccent : Color.secondary.opacity(0.35), lineWidth: current == hex ? 3 : 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Color \(hex)")
                }
            }
        }
    }
}

extension UIColor {
    var hex: String {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        let byte = { (value: CGFloat) in Int((max(0, min(1, value)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }
}

/// A palette to look at, copy from and change. Saves as you go.
struct PaletteView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let itemId: String
    let title: String

    private struct Page: Decodable { let palette: Palette }
    @State private var palette: Palette?
    @State private var colors: [Palette.Swatch] = []
    @State private var revision: Int?
    @State private var editing: Int?
    @State private var copied: String?
    @State private var error: String?
    @State private var saving = false
    @State private var again = false

    private var canEdit: Bool { palette?.canEdit == true }

    var body: some View {
        NavigationStack {
            Group {
                if palette != nil { swatches } else if let error { ContentUnavailableView("Couldn't open this palette", systemImage: "paintpalette", description: Text(error)) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .clusterScreen()
            .navigationTitle(palette?.title ?? title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { dismiss() } }
                if canEdit, colors.count < 48 { ToolbarItem(placement: .topBarTrailing) { Button("Add a color", systemImage: "plus") { add() } } }
            }
        }
        .task {
            do { adopt(try await model.client.get("/api/library/palettes/\(itemId)", as: Page.self).palette) } catch { self.error = error.localizedDescription }
        }
        .sheet(item: Binding(get: { editing.map(Spot.init) }, set: { editing = $0?.index })) { spot in
            SwatchEditor(swatch: colors.indices.contains(spot.index) ? colors[spot.index] : Palette.Swatch(hex: "#57c1ff", name: "")) { change in
                guard colors.indices.contains(spot.index) else { return }
                if let change { colors[spot.index] = change } else { colors.remove(at: spot.index) }
                Task { await save() }
            }
        }
    }

    private struct Spot: Identifiable { let index: Int; var id: Int { index } }

    private var swatches: some View {
        ScrollView {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red).padding(.horizontal) }
            if colors.isEmpty { EmptyNote(text: canEdit ? "Add the first color" : "No colors yet").padding(.top, 80) }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 12)], spacing: 14) {
                ForEach(Array(colors.enumerated()), id: \.offset) { index, swatch in
                    Button { copy(swatch.hex) } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(hex: swatch.hex) ?? .gray).frame(height: 84)
                                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.secondary.opacity(0.25)))
                                .overlay { if copied == swatch.hex { Image(systemName: "checkmark").font(.system(size: 22, weight: .bold)).foregroundStyle(UIColor(Color(hex: swatch.hex) ?? .gray).isLight ? .black : .white) } }
                            if let name = swatch.name.nonEmpty { Text(name).font(.cFootnote).lineLimit(1) }
                            Text(swatch.hex.uppercased()).font(.cCaption).foregroundStyle(.secondary).monospaced()
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(swatch.name.nonEmpty ?? "Color") \(swatch.hex)")
                    .accessibilityHint("Copies it")
                    .contextMenu {
                        Button("Copy", systemImage: "doc.on.doc") { copy(swatch.hex) }
                        if canEdit {
                            Button("Change", systemImage: "pencil") { editing = index }
                            if index > 0 { Button("Move earlier", systemImage: "arrow.left") { colors.swapAt(index, index - 1); Task { await save() } } }
                            if index < colors.count - 1 { Button("Move later", systemImage: "arrow.right") { colors.swapAt(index, index + 1); Task { await save() } } }
                            Button("Remove", systemImage: "trash", role: .destructive) { colors.remove(at: index); Task { await save() } }
                        }
                    }
                }
            }
            .padding()
        }
    }

    private func adopt(_ next: Palette) { palette = next; colors = next.palette.colors; revision = next.revision }
    private func add() { colors.append(Palette.Swatch(hex: "#57c1ff", name: "")); editing = colors.count - 1 }
    private func copy(_ hex: String) {
        UIPasteboard.general.string = hex
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        withAnimation { copied = hex }
        Task { try? await Task.sleep(for: .seconds(1)); withAnimation { if copied == hex { copied = nil } } }
    }

    /// One save at a time; a change made meanwhile goes right after.
    private func save() async {
        guard !saving else { again = true; return }
        saving = true
        repeat {
            again = false
            var body: [String: Any] = ["colors": colors.map { ["hex": $0.hex, "name": $0.name] }]
            if let revision { body["expectedRevision"] = revision }
            do {
                let saved = try await model.client.call("PATCH", "/api/library/palettes/\(itemId)", body, as: Page.self).palette
                revision = saved.revision
                error = nil
            } catch let failure as APIError where failure.status == 409 {
                if let fresh = try? await model.client.fresh("/api/library/palettes/\(itemId)", as: Page.self).palette { adopt(fresh) }
                error = "Someone else changed this palette, so it shows their version now."
            } catch { self.error = error.localizedDescription }
        } while again
        saving = false
    }
}

private struct SwatchEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State var swatch: Palette.Swatch
    /// nil removes it.
    let done: (Palette.Swatch?) -> Void
    @State private var code = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(hex: swatch.hex) ?? .gray).frame(height: 90).listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
                    ColorPicker("Color", selection: Binding(get: { Color(hex: swatch.hex) ?? .gray }, set: { swatch.hex = UIColor($0).hex; code = swatch.hex }), supportsOpacity: false)
                    TextField("#57C1FF", text: $code).monospaced().textInputAutocapitalization(.never).autocorrectionDisabled()
                        .onChange(of: code) { _, value in
                            let typed = value.hasPrefix("#") ? value.lowercased() : "#" + value.lowercased()
                            if Color(hex: typed) != nil { swatch.hex = typed }
                        }
                    TextField("Name", text: $swatch.name)
                }
                Button("Remove", role: .destructive) { done(nil); dismiss() }
            }
            .navigationTitle("Color")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { done(swatch); dismiss() } } }
            .onAppear { code = swatch.hex }
        }
        .presentationDetents([.medium])
        .interactiveDismissDisabled()
    }
}
