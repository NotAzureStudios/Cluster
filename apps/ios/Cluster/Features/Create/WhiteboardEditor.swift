import PhotosUI
import SwiftUI

// MARK: Elements

/// One whiteboard object, kept as the server's own JSON so fields the phone
/// doesn't know about go back unchanged.
struct WBElement: Identifiable {
    var raw: [String: Any]

    var id: String { raw["id"] as? String ?? "" }
    var type: String { raw["type"] as? String ?? "" }
    var locked: Bool { raw["locked"] as? Bool ?? false }

    func number(_ key: String) -> Double? { (raw[key] as? NSNumber)?.doubleValue ?? (raw[key] as? Double) }
    func text(_ key: String) -> String? { raw[key] as? String }

    var isConnector: Bool { type == "line" || type == "arrow" }
    var isShape: Bool { !["path", "line", "arrow", "text", "image", "card"].contains(type) }
    var hasText: Bool { type != "path" && type != "image" }

    var points: [CGPoint] {
        (raw["points"] as? [[String: Any]] ?? []).compactMap { point in
            guard let x = (point["x"] as? NSNumber)?.doubleValue, let y = (point["y"] as? NSNumber)?.doubleValue else { return nil }
            return CGPoint(x: x, y: y)
        }
    }

    /// The box the object covers, in board units.
    var bounds: CGRect {
        switch type {
        case "path":
            let all = points
            guard let first = all.first else { return .zero }
            let rect = all.reduce(CGRect(origin: first, size: .zero)) { $0.union(CGRect(origin: $1, size: .zero)) }
            return rect.insetBy(dx: -6, dy: -6)
        case "line", "arrow":
            let x1 = number("x1") ?? 0, y1 = number("y1") ?? 0, x2 = number("x2") ?? 0, y2 = number("y2") ?? 0
            return CGRect(x: min(x1, x2), y: min(y1, y2), width: max(12, abs(x2 - x1)), height: max(12, abs(y2 - y1)))
        case "text":
            let size = number("fontSize") ?? 20
            let length = Double((text("text") ?? "").count)
            return CGRect(x: (number("x") ?? 0) - 6, y: (number("y") ?? 0) - 4, width: max(70, length * size * 0.55), height: size + 12)
        default:
            var rect = CGRect(x: number("x") ?? 0, y: number("y") ?? 0, width: number("width") ?? 160, height: number("height") ?? 100)
            rect = rect.standardized
            return rect
        }
    }

    func moved(by delta: CGSize) -> WBElement {
        var next = self
        switch type {
        case "path":
            next.raw["points"] = (raw["points"] as? [[String: Any]] ?? []).map { point in
                var moved = point
                moved["x"] = ((point["x"] as? NSNumber)?.doubleValue ?? 0) + delta.width
                moved["y"] = ((point["y"] as? NSNumber)?.doubleValue ?? 0) + delta.height
                return moved
            }
        case "line", "arrow":
            next.raw["x1"] = (number("x1") ?? 0) + delta.width
            next.raw["y1"] = (number("y1") ?? 0) + delta.height
            next.raw["x2"] = (number("x2") ?? 0) + delta.width
            next.raw["y2"] = (number("y2") ?? 0) + delta.height
        default:
            next.raw["x"] = (number("x") ?? 0) + delta.width
            next.raw["y"] = (number("y") ?? 0) + delta.height
        }
        return next
    }
}

// MARK: Drawing

enum WBDraw {
    static func color(_ hex: String?, _ fallback: Color) -> Color {
        guard let hex, hex != "transparent", !hex.isEmpty else { return fallback }
        return Color(hex: hex) ?? fallback
    }

    static func draw(_ element: WBElement, in context: inout GraphicsContext, selected: Bool) {
        let stroke = color(element.text("stroke"), Color(hex: "#111827") ?? .black)
        let width = element.number("strokeWidth") ?? 2
        let style = StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: (element.raw["dashed"] as? Bool) == true ? [8, 6] : [])
        context.opacity = element.number("opacity") ?? 1
        defer { context.opacity = 1 }
        switch element.type {
        case "path":
            let points = element.points
            guard let first = points.first else { return }
            var path = Path()
            path.move(to: first)
            for point in points.dropFirst() { path.addLine(to: point) }
            context.stroke(path, with: .color(stroke), style: style)
        case "line", "arrow":
            let start = CGPoint(x: element.number("x1") ?? 0, y: element.number("y1") ?? 0)
            let end = CGPoint(x: element.number("x2") ?? 0, y: element.number("y2") ?? 0)
            var path = Path()
            path.move(to: start)
            path.addLine(to: end)
            if element.type == "arrow" {
                let angle = atan2(end.y - start.y, end.x - start.x), size = 14.0
                path.move(to: end)
                path.addLine(to: CGPoint(x: end.x - size * cos(angle - .pi / 7), y: end.y - size * sin(angle - .pi / 7)))
                path.move(to: end)
                path.addLine(to: CGPoint(x: end.x - size * cos(angle + .pi / 7), y: end.y - size * sin(angle + .pi / 7)))
            }
            context.stroke(path, with: .color(stroke), style: style)
            if let label = element.text("text")?.nonEmpty {
                context.draw(Text(label).font(.system(size: 13)).foregroundColor(stroke), at: CGPoint(x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 - 10))
            }
        case "text":
            guard let text = element.text("text")?.nonEmpty else { return }
            context.draw(Text(text).font(.system(size: element.number("fontSize") ?? 20)).foregroundColor(stroke),
                         at: CGPoint(x: element.number("x") ?? 0, y: element.number("y") ?? 0), anchor: .topLeading)
        case "image":
            let rect = element.bounds
            if let picture = WBPictures.picture(element) {
                let fit = min(rect.width / max(1, picture.size.width), rect.height / max(1, picture.size.height)), size = CGSize(width: picture.size.width * fit, height: picture.size.height * fit)
                context.opacity = element.number("opacity") ?? 1
                context.draw(Image(uiImage: picture), in: CGRect(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2, width: size.width, height: size.height))
                context.opacity = 1
                return
            }
            context.fill(Path(roundedRect: rect, cornerRadius: 6), with: .color(.gray.opacity(0.15)))
            context.draw(Text(Image(systemName: "photo")).font(.system(size: 22)).foregroundColor(.gray), at: CGPoint(x: rect.midX, y: rect.midY))
        default:
            let rect = element.bounds
            let shape: Path
            switch element.type {
            case "ellipse": shape = Path(ellipseIn: rect)
            case "diamond":
                var path = Path()
                path.move(to: CGPoint(x: rect.midX, y: rect.minY)); path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
                path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY)); path.addLine(to: CGPoint(x: rect.minX, y: rect.midY)); path.closeSubpath()
                shape = path
            case "terminator": shape = Path(roundedRect: rect, cornerRadius: rect.height / 2)
            default: shape = Path(roundedRect: rect, cornerRadius: element.type == "card" || element.type == "sticky" ? 10 : 4)
            }
            let fallbackFill: Color = element.type == "sticky" ? .yellow.opacity(0.35) : element.type == "card" ? .white : .clear
            context.fill(shape, with: .color(color(element.text("fill"), fallbackFill)))
            if element.type == "card" {
                context.fill(Path(CGRect(x: rect.minX, y: rect.minY, width: 4, height: rect.height)), with: .color(color(element.text("accent"), .clusterAccent)))
                context.stroke(shape, with: .color(color(element.text("accent"), .gray).opacity(0.5)), style: StrokeStyle(lineWidth: 1))
            } else if element.type == "sticky" {
                context.stroke(shape, with: .color(stroke.opacity(0.35)), lineWidth: 1)
            } else {
                context.stroke(shape, with: .color(stroke), style: style)
            }
            let label = [element.text("title")?.nonEmpty, element.text("text")?.nonEmpty].compactMap { $0 }.joined(separator: "\n")
            if !label.isEmpty {
                let resolved = context.resolve(Text(label).font(.system(size: element.number("fontSize") ?? 14)).foregroundColor(color(element.text("textColor"), Color(hex: "#111827") ?? .black)))
                if element.type == "ellipse" || element.type == "diamond" {
                    // In the middle: the corners of the box are outside the shape.
                    let part = element.type == "ellipse" ? 0.7 : 0.5, size = resolved.measure(in: CGSize(width: rect.width * part, height: rect.height * part))
                    context.draw(resolved, in: CGRect(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2, width: size.width, height: size.height))
                } else {
                    context.draw(resolved, in: rect.insetBy(dx: 8, dy: 6))
                }
            }
        }
        if selected {
            context.stroke(Path(element.bounds.insetBy(dx: -4, dy: -4)), with: .color(.clusterAccent), style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
            if element.isShape || element.type == "card" || element.type == "image" {
                let corner = CGPoint(x: element.bounds.maxX + 4, y: element.bounds.maxY + 4)
                context.fill(Path(ellipseIn: CGRect(x: corner.x - 7, y: corner.y - 7, width: 14, height: 14)), with: .color(.clusterAccent))
            }
        }
    }
}

// MARK: Editor

private struct BoardOp {
    let kind: String
    let payload: [String: Any]
}

private enum Tool: String, CaseIterable, Identifiable {
    case select, pen, sticky, box, ellipse, diamond, text, arrow, line, card, eraser
    var id: String { rawValue }
    var label: String {
        switch self {
        case .select: "Select"
        case .pen: "Draw"
        case .sticky: "Sticky note"
        case .box: "Box"
        case .ellipse: "Circle"
        case .diamond: "Diamond"
        case .text: "Text"
        case .arrow: "Arrow"
        case .line: "Line"
        case .card: "Card"
        case .eraser: "Eraser"
        }
    }
    var icon: String {
        switch self {
        case .select: "cursorarrow"
        case .pen: "pencil.tip"
        case .sticky: "note.text"
        case .box: "square"
        case .ellipse: "circle"
        case .diamond: "diamond"
        case .text: "textformat"
        case .arrow: "arrow.up.right"
        case .line: "line.diagonal"
        case .card: "rectangle.on.rectangle"
        case .eraser: "eraser"
        }
    }
}

/// Edit a whiteboard: draw, add and arrange objects, undo. Every change is saved
/// as the same operations the web sends, so edits from both merge.
/// Pictures on a board are stored in it; each is read once.
enum WBPictures {
    private static let read = NSCache<NSString, UIImage>()

    static func picture(_ element: WBElement) -> UIImage? {
        guard let source = element.text("src"), source.hasPrefix("data:image/"), let comma = source.firstIndex(of: ",") else { return nil }
        let key = "\(element.id)-\(source.utf8.count)" as NSString
        if let known = read.object(forKey: key) { return known }
        guard let data = Data(base64Encoded: String(source[source.index(after: comma)...])), let image = UIImage(data: data) else { return nil }
        read.setObject(image, forKey: key)
        return image
    }

    /// A photo made small enough to live in the board, where the web puts it too.
    static func element(_ data: Data, at center: CGPoint) -> WBElement? {
        guard let image = UIImage(data: data) else { return nil }
        let scale = min(1, 1_600 / max(image.size.width, image.size.height)), size = CGSize(width: max(1, (image.size.width * scale).rounded()), height: max(1, (image.size.height * scale).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let jpeg = small.jpegData(compressionQuality: 0.82) else { return nil }
        let shown = min(1, 420 / max(size.width, size.height)), width = max(120, (size.width * shown).rounded()), height = max(90, (size.height * shown).rounded())
        return WBElement(raw: ["id": Delivery.newId("wb"), "type": "image", "x": center.x - width / 2, "y": center.y - height / 2, "width": width, "height": height,
                               "src": "data:image/jpeg;base64,\(jpeg.base64EncodedString())", "alt": "Photo", "originalName": "Photo \(Format.fileStamp()).jpg", "opacity": 1])
    }
}

/// Two fingers move the board and zoom it, whatever tool is picked.
struct WBTwoFingers: UIViewRepresentable {
    let began: () -> Void
    let moved: (_ by: CGSize, _ scale: CGFloat, _ around: CGPoint) -> Void
    let ended: () -> Void

    func makeUIView(context: Context) -> Catcher { Catcher() }
    func updateUIView(_ view: Catcher, context: Context) { view.began = began; view.moved = moved; view.ended = ended }

    final class Catcher: UIView, UIGestureRecognizerDelegate {
        var began: () -> Void = {}
        var moved: (CGSize, CGFloat, CGPoint) -> Void = { _, _, _ in }
        var ended: () -> Void = {}
        private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned))
        private lazy var pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
        private var active = 0

        /// The touches land on the board drawn in front, so the recognizers sit on what holds them both.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            for gesture in [pan, pinch] as [UIGestureRecognizer] { gesture.view?.removeGestureRecognizer(gesture) }
            guard window != nil else { return }
            var host: UIView = self
            while let parent = host.superview, !(parent is UIWindow) { host = parent; if String(describing: Swift.type(of: host)).contains("HostingView") { break } }
            pan.minimumNumberOfTouches = 2
            pan.maximumNumberOfTouches = 2
            for gesture in [pan, pinch] as [UIGestureRecognizer] { gesture.delegate = self; gesture.cancelsTouchesInView = false; host.addGestureRecognizer(gesture) }
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { bounds.contains(touch.location(in: self)) }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        private func count(_ gesture: UIGestureRecognizer) {
            if gesture.state == .began { active += 1; if active == 1 { began() } }
            if [.ended, .cancelled, .failed].contains(gesture.state) { active = max(0, active - 1); if active == 0 { ended() } }
        }
        @objc private func panned() {
            count(pan)
            let by = pan.translation(in: self)
            pan.setTranslation(.zero, in: self)
            if pan.state == .changed { moved(CGSize(width: by.x, height: by.y), 1, .zero) }
        }
        @objc private func pinched() {
            count(pinch)
            if pinch.state == .changed { moved(.zero, pinch.scale, pinch.location(in: self)); pinch.scale = 1 }
        }
    }
}

struct WhiteboardEditor: View {
    @Environment(AppModel.self) private var model
    let whiteboardId: String
    let name: String

    @State private var elements: [WBElement] = []
    @State private var background = "#ffffff"
    @State private var sequence = 0
    @State private var loaded = false
    @State private var loadError: String?
    @State private var notice: String?

    @State private var tool: Tool = .select
    @State private var stroke = "#111827"
    @State private var selectedId: String?
    @State private var zoom: CGFloat = 1
    @State private var pan: CGSize = .zero
    @State private var panStart: CGSize?

    // An object or stroke being made or moved right now.
    @State private var drawing: [CGPoint] = []
    @State private var dragStart: CGPoint?
    @State private var dragOriginal: WBElement?
    @State private var resizing = false
    @State private var preview: WBElement?
    /// Two fingers are moving the board: whatever one finger had started is dropped.
    @State private var steering = false
    @State private var thickness = 3
    @State private var photo: PhotosPickerItem?
    @State private var canvasSize = CGSize.zero

    @State private var undoStack: [[(BoardOp, BoardOp)]] = []
    @State private var redoStack: [[(BoardOp, BoardOp)]] = []
    @State private var sending: [[String: Any]] = []
    @State private var busy = false
    @State private var editingText: WBElement?

    @State private var clientId = "ios-" + String(UUID().uuidString.prefix(8)).lowercased()
    static let palette = ["#111827", "#57c1ff", "#a78bfa", "#f472b6", "#f87171", "#fb923c", "#facc15", "#4ade80", "#ffffff"]

    private var scale: CGFloat { zoom }
    private var selected: WBElement? { elements.first { $0.id == selectedId } }

    var body: some View {
        Group {
            if let loadError {
                ContentUnavailableView("Couldn't open this whiteboard", systemImage: "scribble", description: Text(loadError))
            } else if !loaded {
                ProgressView()
            } else {
                canvas
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        // The whole screen is canvas: no tab bar under it.
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            // Every editor: Undo in the bar, Redo first in More.
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Undo", systemImage: "arrow.uturn.backward") { undo() }.disabled(undoStack.isEmpty || busy)
                Menu("More", systemImage: "ellipsis.circle") {
                    Button("Redo", systemImage: "arrow.uturn.forward") { redo() }.disabled(redoStack.isEmpty || busy)
                    Button("Fit everything", systemImage: "arrow.up.left.and.down.right.magnifyingglass") { withAnimation { fit(in: canvasSize) } }
                }
            }
        }
        .task { await load() }
        .task(id: loaded) {
            // Pick up other people's edits while the board is open.
            guard loaded else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                if !busy && dragStart == nil { await pull() }
            }
        }
        .sheet(item: Binding(get: { editingText.map { TextTarget(element: $0) } }, set: { editingText = $0?.element })) { target in
            WBTextSheet(element: target.element) { patch in commit([patchPair(target.element, patch)]) }
        }
    }

    private struct TextTarget: Identifiable { let element: WBElement; var id: String { element.id } }

    private var canvas: some View {
        GeometryReader { proxy in
            // Read here: what only the drawing reads doesn't redraw it when it changes.
            let pan = pan, scale = scale, elements = elements, selectedId = selectedId, preview = preview, drawing = drawing, stroke = stroke, thickness = thickness
            ZStack(alignment: .bottom) {
                Canvas { context, _ in
                    context.translateBy(x: pan.width, y: pan.height)
                    context.scaleBy(x: scale, y: scale)
                    for element in elements { WBDraw.draw(element, in: &context, selected: element.id == selectedId) }
                    if let preview { WBDraw.draw(preview, in: &context, selected: false) }
                    if drawing.count > 1 {
                        var path = Path()
                        path.move(to: drawing[0])
                        for point in drawing.dropFirst() { path.addLine(to: point) }
                        context.stroke(path, with: .color(WBDraw.color(stroke, .black)), style: StrokeStyle(lineWidth: CGFloat(thickness), lineCap: .round, lineJoin: .round))
                    }
                }
                .background(WBDraw.color(background, .white))
                .contentShape(Rectangle())
                .gesture(dragGesture)
                .background {
                    WBTwoFingers(began: twoFingers, moved: steer, ended: {
                        // The last finger to lift isn't the start of a stroke.
                        Task { try? await Task.sleep(for: .milliseconds(250)); steering = false }
                    })
                }
                .simultaneousGesture(SpatialTapGesture().onEnded { tap in handleTap(board(tap.location)) })

                VStack(spacing: 8) {
                    if let notice {
                        Text(notice).font(.cFootnote).padding(.horizontal, 14).padding(.vertical, 8)
                            .clusterGlass(in: Capsule())
                            .onTapGesture { self.notice = nil }
                    }
                    if let selected { selectionBar(selected) }
                    toolBar
                }
                .padding(.bottom, 10)
            }
            .onChange(of: proxy.size, initial: true) { _, size in canvasSize = size; if self.pan == .zero { fit(in: size) } }
        }
    }

    // MARK: Bars

    /// Tools scroll; the colour (with thickness for the pen) stays at the end,
    /// so it's always in reach on a phone.
    private var toolBar: some View {
        HStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 2) {
                    ForEach(Tool.allCases) { item in
                        Button { tool = item; selectedId = nil } label: {
                            Image(systemName: item.icon).frame(width: 40, height: 40)
                                .background(tool == item ? Color.clusterAccent.opacity(0.2) : .clear, in: RoundedRectangle(cornerRadius: 10))
                        }
                        .accessibilityLabel(item.label)
                        .accessibilityAddTraits(tool == item ? .isSelected : [])
                    }
                    PhotosPicker(selection: $photo, matching: .images) { Image(systemName: "photo").frame(width: 40, height: 40) }.accessibilityLabel("Photo")
                        .onChange(of: photo) { _, item in if let item { photo = nil; Task { await addPhoto(item) } } }
                }
                .padding(.horizontal, 6)
            }
            .mask(LinearGradient(stops: [.init(color: .black, location: 0.88), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing))
            Divider().frame(height: 24)
            Menu {
                Picker("Color", selection: Binding(get: { stroke }, set: { hex in stroke = hex; if let selected { recolor(selected, hex) } })) {
                    ForEach(Self.palette, id: \.self) { hex in
                        // Menus draw symbols in one colour: a drawn circle keeps its own.
                        Label { Text(Self.colorName(hex)) } icon: { Image(uiImage: Self.swatch(hex)) }.tag(hex)
                    }
                }
                if tool == .pen {
                    Picker("Thickness", selection: $thickness) { Text("Thin").tag(2); Text("Medium").tag(3); Text("Thick").tag(7); Text("Marker").tag(14) }
                }
            } label: {
                Circle().fill(Color(hex: stroke) ?? .black).frame(width: 24, height: 24)
                    .overlay(Circle().stroke(Color.gray.opacity(0.5), lineWidth: 1))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Color and thickness, \(Self.colorName(stroke))")
        }
        .frame(height: 50)
        .clusterGlass(in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 10)
    }

    static func swatch(_ hex: String) -> UIImage {
        let color = UIColor(Color(hex: hex) ?? .black)
        return UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { context in
            color.setFill()
            UIColor.systemGray3.setStroke()
            let circle = UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: 18, height: 18))
            circle.fill()
            circle.lineWidth = 1
            circle.stroke()
        }.withRenderingMode(.alwaysOriginal)
    }

    static func colorName(_ hex: String) -> String {
        switch hex {
        case "#111827": "Black"
        case "#57c1ff": "Blue"
        case "#a78bfa": "Violet"
        case "#f472b6": "Pink"
        case "#f87171": "Red"
        case "#fb923c": "Orange"
        case "#facc15": "Yellow"
        case "#4ade80": "Green"
        case "#ffffff": "White"
        default: hex
        }
    }

    private func selectionBar(_ element: WBElement) -> some View {
        HStack(spacing: 14) {
            if element.hasText { Button("Edit text", systemImage: "character.cursor.ibeam") { editingText = element } }
            Button("Duplicate", systemImage: "plus.square.on.square") { duplicate(element) }
            Button("Delete", systemImage: "trash", role: .destructive) { remove(element) }
        }
        .labelStyle(.iconOnly)
        .font(.title3)
        .padding(.horizontal, 18).padding(.vertical, 10)
        .clusterGlass(in: Capsule())
        .disabled(element.locked)
    }

    // MARK: Gestures

    private func steer(_ by: CGSize, _ factor: CGFloat, _ around: CGPoint) {
        let next = max(0.15, min(6, zoom * factor)), ratio = next / zoom
        pan = CGSize(width: around.x - (around.x - pan.width) * ratio + by.width, height: around.y - (around.y - pan.height) * ratio + by.height)
        zoom = next
    }
    private func twoFingers() {
        steering = true
        drawing = []
        preview = nil
        if let original = dragOriginal, let index = elements.firstIndex(where: { $0.id == original.id }) { elements[index] = original }
        dragOriginal = nil
        panStart = nil
    }

    private func addPhoto(_ item: PhotosPickerItem) async {
        let middle = board(CGPoint(x: canvasSize.width / 2, y: canvasSize.height / 2))
        guard let data = try? await item.loadTransferable(type: Data.self), let made = WBPictures.element(data, at: middle) else { notice = "That picture couldn't be read."; return }
        create(made)
        tool = .select
        selectedId = made.id
    }

    private func board(_ point: CGPoint) -> CGPoint {
        CGPoint(x: (point.x - pan.width) / scale, y: (point.y - pan.height) / scale)
    }

    private func hit(_ point: CGPoint) -> WBElement? {
        elements.last { $0.bounds.insetBy(dx: -8, dy: -8).contains(point) }
    }

    private var dragGesture: some Gesture {
        DragGesture(minimumDistance: 2)
            .onChanged { value in
                guard !steering else { return }
                let start = board(value.startLocation), now = board(value.location)
                switch tool {
                case .select:
                    if dragStart == nil {
                        dragStart = start
                        if let current = selected, current.isShape || current.type == "card" || current.type == "image",
                           hypot(start.x - (current.bounds.maxX + 4), start.y - (current.bounds.maxY + 4)) < 22 / scale {
                            dragOriginal = current
                            resizing = true
                        } else if let target = hit(start), !target.locked {
                            selectedId = target.id
                            dragOriginal = target
                            resizing = false
                        } else {
                            dragOriginal = nil
                            panStart = pan
                        }
                    }
                    if let original = dragOriginal {
                        let next: WBElement
                        if resizing {
                            var resized = original
                            resized.raw["width"] = max(30, (original.number("width") ?? 160) + now.x - start.x)
                            resized.raw["height"] = max(24, (original.number("height") ?? 100) + now.y - start.y)
                            next = resized
                        } else {
                            next = original.moved(by: CGSize(width: now.x - start.x, height: now.y - start.y))
                        }
                        if let index = elements.firstIndex(where: { $0.id == original.id }) { elements[index] = next }
                    } else if let panStart {
                        pan = CGSize(width: panStart.width + value.translation.width, height: panStart.height + value.translation.height)
                    }
                case .pen:
                    if drawing.isEmpty { drawing = [start] }
                    if let last = drawing.last, hypot(now.x - last.x, now.y - last.y) > 1.5 / scale { drawing.append(now) }
                case .eraser:
                    if let target = hit(now), !target.locked { remove(target) }
                default:
                    dragStart = start
                    preview = shape(for: tool, from: start, to: now)
                }
            }
            .onEnded { _ in
                defer { dragStart = nil; dragOriginal = nil; panStart = nil; resizing = false }
                guard !steering else { return }
                switch tool {
                case .select:
                    guard let original = dragOriginal, let current = elements.first(where: { $0.id == original.id }) else { return }
                    if resizing {
                        let forward = BoardOp(kind: "element.resize", payload: ["id": current.id, "width": current.number("width") ?? 0, "height": current.number("height") ?? 0])
                        let back = BoardOp(kind: "element.resize", payload: ["id": current.id, "width": original.number("width") ?? 0, "height": original.number("height") ?? 0])
                        commit([(forward, back)], applied: true)
                    } else if current.type == "path" || current.isConnector {
                        commit([patchPair(original, geometry(current), applied: true)], applied: true)
                    } else {
                        let forward = BoardOp(kind: "element.move", payload: ["id": current.id, "x": current.number("x") ?? 0, "y": current.number("y") ?? 0])
                        let back = BoardOp(kind: "element.move", payload: ["id": current.id, "x": original.number("x") ?? 0, "y": original.number("y") ?? 0])
                        commit([(forward, back)], applied: true)
                    }
                case .pen:
                    let points = simplify(drawing)
                    drawing = []
                    guard points.count > 1 else { return }
                    create(WBElement(raw: ["id": Delivery.newId("wb"), "type": "path", "stroke": stroke, "strokeWidth": thickness,
                                           "points": points.map { ["x": round($0.x * 10) / 10, "y": round($0.y * 10) / 10] }]))
                case .eraser:
                    return
                default:
                    if let made = preview { create(made); tool = .select; selectedId = made.id }
                    preview = nil
                }
            }
    }

    private func handleTap(_ point: CGPoint) {
        switch tool {
        case .select:
            selectedId = hit(point)?.id
        case .eraser:
            if let target = hit(point), !target.locked { remove(target) }
        case .pen:
            return
        default:
            // A tap drops an object at its usual size.
            let size: CGSize = tool == .sticky ? CGSize(width: 180, height: 160) : tool == .card ? CGSize(width: 220, height: 120) : CGSize(width: 170, height: 100)
            let end = tool == .arrow || tool == .line ? CGPoint(x: point.x + 140, y: point.y) : CGPoint(x: point.x + size.width, y: point.y + size.height)
            guard let made = shape(for: tool, from: point, to: end) else { return }
            create(made)
            tool = .select
            selectedId = made.id
            if made.hasText && made.type != "line" && made.type != "arrow" { editingText = made }
        }
    }

    private func shape(for tool: Tool, from start: CGPoint, to end: CGPoint) -> WBElement? {
        let id = Delivery.newId("wb")
        let rect = CGRect(x: min(start.x, end.x), y: min(start.y, end.y), width: abs(end.x - start.x), height: abs(end.y - start.y))
        switch tool {
        case .arrow, .line:
            return WBElement(raw: ["id": id, "type": tool.rawValue, "x1": start.x, "y1": start.y, "x2": end.x, "y2": end.y, "text": "", "stroke": stroke, "strokeWidth": 2])
        case .text:
            return WBElement(raw: ["id": id, "type": "text", "x": start.x, "y": start.y, "text": "Text", "stroke": stroke, "fontSize": 22])
        case .card:
            return WBElement(raw: ["id": id, "type": "card", "x": rect.minX, "y": rect.minY, "width": max(160, rect.width), "height": max(90, rect.height),
                                   "title": "Card", "text": "", "accent": stroke == "#111827" ? "#57c1ff" : stroke, "fill": "#ffffff", "textColor": "#111827"])
        case .sticky:
            return WBElement(raw: ["id": id, "type": "sticky", "x": rect.minX, "y": rect.minY, "width": max(80, rect.width), "height": max(70, rect.height),
                                   "text": "", "stroke": "#eab308", "strokeWidth": 1, "fill": "#fef08a", "textColor": "#111827"])
        case .box, .ellipse, .diamond:
            return WBElement(raw: ["id": id, "type": tool.rawValue, "x": rect.minX, "y": rect.minY, "width": max(30, rect.width), "height": max(24, rect.height),
                                   "text": "", "stroke": stroke, "strokeWidth": 2, "fill": "transparent", "textColor": "#111827"])
        default:
            return nil
        }
    }

    /// Fewer points for a stroke, keeping its shape.
    private func simplify(_ points: [CGPoint]) -> [CGPoint] {
        guard points.count > 2 else { return points }
        var kept = [points[0]]
        for point in points.dropFirst() where hypot(point.x - kept.last!.x, point.y - kept.last!.y) > 2 { kept.append(point) }
        if kept.last != points.last { kept.append(points.last!) }
        return Array(kept.prefix(2000))
    }

    private func fit(in size: CGSize) {
        guard !elements.isEmpty, size.width > 0 else { return }
        let all = elements.map(\.bounds).reduce(CGRect.null) { $0.union($1) }.insetBy(dx: -40, dy: -40)
        zoom = max(0.15, min(2, min(size.width / max(all.width, 1), (size.height - 120) / max(all.height, 1))))
        pan = CGSize(width: -all.minX * zoom + (size.width - all.width * zoom) / 2, height: -all.minY * zoom + 20)
    }

    // MARK: Changes

    private func geometry(_ element: WBElement) -> [String: Any] {
        var patch: [String: Any] = [:]
        for key in ["points", "x1", "y1", "x2", "y2", "x", "y"] { if let value = element.raw[key] { patch[key] = value } }
        return patch
    }

    /// A patch and the patch that undoes it. With `applied`, the change is already on screen and `element` holds the old values.
    private func patchPair(_ element: WBElement, _ patch: [String: Any], applied: Bool = false) -> (BoardOp, BoardOp) {
        var before: [String: Any] = [:]
        for key in patch.keys { before[key] = element.raw[key] ?? NSNull() }
        return (BoardOp(kind: "element.patch", payload: ["id": element.id, "patch": patch]),
                BoardOp(kind: "element.patch", payload: ["id": element.id, "patch": before]))
    }

    private func create(_ element: WBElement) {
        commit([(BoardOp(kind: "element.create", payload: ["element": element.raw]), BoardOp(kind: "element.delete", payload: ["id": element.id]))])
    }

    private func remove(_ element: WBElement) {
        if selectedId == element.id { selectedId = nil }
        commit([(BoardOp(kind: "element.delete", payload: ["id": element.id]), BoardOp(kind: "element.create", payload: ["element": element.raw]))])
    }

    private func duplicate(_ element: WBElement) {
        var copy = element.moved(by: CGSize(width: 24, height: 24))
        copy.raw["id"] = Delivery.newId("wb")
        copy.raw["locked"] = nil
        create(copy)
        selectedId = copy.id
    }

    private func recolor(_ element: WBElement, _ hex: String) {
        guard !element.locked else { return }
        let patch: [String: Any] = element.type == "card" ? ["accent": hex] : element.type == "sticky" ? ["fill": hex] : ["stroke": hex]
        commit([patchPair(element, patch)])
    }

    /// Apply locally, remember how to undo it, and send it.
    private func commit(_ pairs: [(BoardOp, BoardOp)], applied: Bool = false) {
        if !applied { for pair in pairs { apply(pair.0) } }
        undoStack.append(pairs)
        if undoStack.count > 100 { undoStack.removeFirst() }
        redoStack.removeAll()
        send(pairs.map(\.0))
    }

    private func undo() {
        guard let last = undoStack.popLast() else { return }
        let back = last.reversed().map(\.1)
        back.forEach(apply)
        redoStack.append(last)
        send(back)
    }

    private func redo() {
        guard let last = redoStack.popLast() else { return }
        let forward = last.map(\.0)
        forward.forEach(apply)
        undoStack.append(last)
        send(forward)
    }

    private func apply(_ op: BoardOp) {
        let payload = op.payload
        switch op.kind {
        case "element.create":
            guard let raw = payload["element"] as? [String: Any], let id = raw["id"] as? String, !elements.contains(where: { $0.id == id }) else { return }
            elements.append(WBElement(raw: raw))
        case "element.delete":
            elements.removeAll { $0.id == payload["id"] as? String }
        case "element.move", "element.resize":
            guard let index = elements.firstIndex(where: { $0.id == payload["id"] as? String }) else { return }
            if op.kind == "element.move", payload["x"] == nil {
                elements[index] = elements[index].moved(by: CGSize(width: (payload["dx"] as? NSNumber)?.doubleValue ?? 0, height: (payload["dy"] as? NSNumber)?.doubleValue ?? 0))
            } else {
                for key in ["x", "y", "width", "height"] where payload[key] != nil { elements[index].raw[key] = payload[key] }
            }
        case "element.patch":
            guard let index = elements.firstIndex(where: { $0.id == payload["id"] as? String }), let patch = payload["patch"] as? [String: Any] else { return }
            for (key, value) in patch where key != "id" {
                if value is NSNull { elements[index].raw.removeValue(forKey: key) } else { elements[index].raw[key] = value }
            }
        case "batch.transform":
            let ids = Set(payload["ids"] as? [String] ?? [])
            let delta = CGSize(width: (payload["dx"] as? NSNumber)?.doubleValue ?? 0, height: (payload["dy"] as? NSNumber)?.doubleValue ?? 0)
            for index in elements.indices where ids.contains(elements[index].id) { elements[index].raw["x"] = (elements[index].number("x") ?? 0) + delta.width; elements[index].raw["y"] = (elements[index].number("y") ?? 0) + delta.height }
        case "group.set":
            let ids = Set(payload["ids"] as? [String] ?? [])
            for index in elements.indices where ids.contains(elements[index].id) { elements[index].raw["groupId"] = payload["groupId"] ?? NSNull() }
        default:
            break
        }
    }

    // MARK: Server

    private func send(_ ops: [BoardOp]) {
        sending.append(contentsOf: ops.map { ["id": Delivery.newId("op"), "kind": $0.kind, "payload": $0.payload] })
        Task { await flush() }
    }

    private func flush() async {
        guard !busy, !sending.isEmpty else { return }
        busy = true
        let batch = sending
        sending.removeAll()
        struct Result: Decodable { let currentSequence: Int? }
        do {
            let result = try await model.client.call("POST", "/api/whiteboards/\(whiteboardId)/operations",
                                                     ["clientId": clientId, "baseSequence": sequence, "operations": batch], as: Result.self)
            if let next = result.currentSequence { sequence = next }
            busy = false
            if !sending.isEmpty { await flush() }
        } catch let failure as APIError where failure.status == 409 {
            busy = false
            sending.removeAll()
            undoStack.removeAll()
            redoStack.removeAll()
            notice = failure.code == "WHITEBOARD_ELEMENT_LOCKED" ? "That object is locked." : "Someone else changed that object at the same time, so the board was refreshed."
            await load()
        } catch {
            busy = false
            sending.insert(contentsOf: batch, at: 0)
            notice = "Not saved yet: \(error.localizedDescription). Tap to dismiss; it tries again with your next change."
        }
    }

    private func load() async {
        do {
            let raw = try await model.client.json("/api/whiteboards/\(whiteboardId)")
            elements = (raw["elements"] as? [[String: Any]] ?? []).map(WBElement.init(raw:))
            sequence = (raw["operationSequence"] as? NSNumber)?.intValue ?? 0
            background = (raw["backgroundColor"] as? String) ?? ((raw["settings"] as? [String: Any])?["backgroundColor"] as? String) ?? "#ffffff"
            if let selectedId, !elements.contains(where: { $0.id == selectedId }) { self.selectedId = nil }
            loaded = true
        } catch {
            if !loaded { loadError = error.localizedDescription }
        }
    }

    /// Other people's changes since the last one this board knows.
    private func pull() async {
        guard let feed = try? await model.client.json("/api/whiteboards/\(whiteboardId)/operations?after=\(sequence)&limit=250") else { return }
        if feed["resetRequired"] as? Bool == true { await load(); return }
        let ops = feed["operations"] as? [[String: Any]] ?? []
        guard !busy, sending.isEmpty else { return }
        for op in ops where (op["clientId"] as? String) != clientId {
            if let kind = op["kind"] as? String, let payload = op["payload"] as? [String: Any] {
                if kind == "snapshot.restore" || kind == "history.restore" { await load(); return }
                apply(BoardOp(kind: kind, payload: payload))
            }
        }
        if let through = (feed["returnedThroughSequence"] as? NSNumber)?.intValue { sequence = max(sequence, through) }
    }
}

/// The words on an object; a card has a title and a body.
private struct WBTextSheet: View {
    @Environment(\.dismiss) private var dismiss
    let element: WBElement
    let save: ([String: Any]) -> Void

    @State private var title: String
    @State private var text: String
    @State private var size: Double

    init(element: WBElement, save: @escaping ([String: Any]) -> Void) {
        self.element = element
        self.save = save
        _title = State(initialValue: element.text("title") ?? "")
        _text = State(initialValue: element.text("text") ?? "")
        _size = State(initialValue: element.number("fontSize") ?? (element.type == "text" ? 22 : 14))
    }

    var body: some View {
        NavigationStack {
            Form {
                if element.type == "card" { TextField("Title", text: $title) }
                TextField(element.isConnector ? "Label" : "Text", text: $text, axis: .vertical).lineLimit(2...10)
                if !element.isConnector {
                    Stepper("Text size \(Int(size))", value: $size, in: 10...72, step: 2)
                }
            }
            .navigationTitle("Edit text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        var patch: [String: Any] = ["text": text]
                        if element.type == "card" { patch["title"] = title }
                        if !element.isConnector { patch["fontSize"] = size }
                        save(patch)
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium])
    }
}

// MARK: New whiteboard

struct NewWhiteboardView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var presetProjectId: String = ""
    var created: () async -> Void = {}

    @State private var projects: [Project] = []
    @State private var projectId = ""
    @State private var name = ""
    @State private var details = ""
    @State private var busy = false
    @State private var error: String?
    @State private var opened: OpenedBoard?

    struct OpenedBoard: Hashable { let id: String; let name: String }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Whiteboard name", text: $name).font(.cHeadline)
                    TextField("What it's for", text: $details, axis: .vertical).lineLimit(1...4)
                    Picker("Project", selection: $projectId) {
                        Text("No project").tag("")
                        ForEach(projects) { Text($0.name).tag($0.id) }
                    }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("New whiteboard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Creating…" : "Create") { Task { await create() } }.disabled(busy || name.nonEmpty == nil)
                }
            }
            .task {
                projects = ((try? await model.client.get("/api/projects", as: [Project].self)) ?? []).filter { $0.archived != true }
                if projectId.isEmpty { projectId = presetProjectId }
            }
            // Drawing down mustn't close the sheet it opened in.
            .navigationDestination(item: $opened) { board in WhiteboardEditor(whiteboardId: board.id, name: board.name).interactiveDismissDisabled() }
        }
    }

    private func create() async {
        busy = true
        error = nil
        defer { busy = false }
        struct Created: Decodable { let id: String; let name: String }
        var body: [String: Any] = ["name": name.trimmingCharacters(in: .whitespaces), "elements": [Any]()]
        body["projectId"] = projectId.isEmpty ? NSNull() : projectId as Any
        body["description"] = details.nonEmpty.map { $0 as Any } ?? NSNull()
        do {
            let board = try await model.client.call("POST", "/api/whiteboards", body, as: Created.self)
            await created()
            opened = OpenedBoard(id: board.id, name: board.name)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// A whiteboard that's only for looking at, like the one in a packet: drag to move, pinch to zoom.
struct WhiteboardReader: View {
    let elements: [WBElement]
    let background: String
    /// Stays whole and still, for a small picture of it.
    var still = false
    @State private var zoom: CGFloat = 1
    @State private var pan = CGSize.zero
    @State private var held: CGSize?
    @State private var steering = false
    @State private var fitted = false

    /// From what the server hands out to people who only read.
    init(preview: [String: Any], still: Bool = false) {
        background = preview["background"] as? String ?? "#f8fafc"
        self.still = still
        elements = (preview["elements"] as? [[String: Any]] ?? []).enumerated().map { index, item in
            func number(_ key: String) -> Double { (item[key] as? NSNumber)?.doubleValue ?? 0 }
            var raw: [String: Any] = ["id": "r\(index)", "stroke": item["stroke"] ?? "#111827"]
            switch item["k"] as? String {
            case "line": raw.merge(["type": item["arrow"] as? Bool == true ? "arrow" : "line", "x1": number("x1"), "y1": number("y1"), "x2": number("x2"), "y2": number("y2")]) { $1 }
            case "path":
                let flat = (item["points"] as? [NSNumber] ?? []).map(\.doubleValue)
                raw.merge(["type": "path", "strokeWidth": 3, "points": stride(from: 0, to: flat.count - 1, by: 2).map { ["x": flat[$0], "y": flat[$0 + 1]] }]) { $1 }
            case let shape:
                raw.merge(["type": shape == "ellipse" || shape == "diamond" ? shape! : "box", "x": number("x"), "y": number("y"), "width": number("w"), "height": number("h"), "text": item["text"] as? String ?? ""]) { $1 }
                if let fill = item["fill"] as? String { raw["fill"] = fill }
            }
            return WBElement(raw: raw)
        }
    }

    private func fit(_ size: CGSize) {
        guard !elements.isEmpty, size.width > 0 else { return }
        let all = elements.map(\.bounds).reduce(CGRect.null) { $0.union($1) }.insetBy(dx: -30, dy: -30)
        zoom = max(0.05, min(2, min(size.width / max(all.width, 1), size.height / max(all.height, 1))))
        pan = CGSize(width: -all.minX * zoom + (size.width - all.width * zoom) / 2, height: -all.minY * zoom + (size.height - all.height * zoom) / 2)
        fitted = true
    }

    var body: some View {
        GeometryReader { space in
            let pan = pan, zoom = zoom
            Canvas { context, _ in
                context.translateBy(x: pan.width, y: pan.height)
                context.scaleBy(x: zoom, y: zoom)
                for element in elements { WBDraw.draw(element, in: &context, selected: false) }
            }
            .background(WBDraw.color(background, .white))
            .contentShape(Rectangle())
            .gesture(DragGesture().onChanged { drag in guard !steering else { return }; let start = held ?? self.pan; held = start; self.pan = CGSize(width: start.width + drag.translation.width, height: start.height + drag.translation.height) }.onEnded { _ in held = nil }, including: still ? .none : .all)
            .background { if !still { WBTwoFingers(began: { steering = true; held = nil }, moved: { by, factor, around in
                let next = max(0.05, min(6, self.zoom * factor)), ratio = next / self.zoom
                self.pan = CGSize(width: around.x - (around.x - self.pan.width) * ratio + by.width, height: around.y - (around.y - self.pan.height) * ratio + by.height)
                self.zoom = next
            }, ended: { held = nil; Task { try? await Task.sleep(for: .milliseconds(250)); steering = false } }) } }
            .onChange(of: space.size, initial: true) { _, size in if still || !fitted { fit(size) } }
        }
        .clipped()
    }
}
