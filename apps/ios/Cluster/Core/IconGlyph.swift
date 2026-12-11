import SwiftUI

/// Draws a Cluster icon id (`icon:tabler:steam`, `icon:simple-icons:github`)
/// with the same artwork the web uses, loaded from the server's icon library.
struct IconGlyph: View {
    @Environment(AppModel.self) private var model
    let id: String?
    /// Shown until the artwork arrives, or if there is none.
    var fallback = "folder.fill"
    @State private var glyph: IconLibrary.Glyph?

    var body: some View {
        Group {
            if let glyph {
                Canvas { context, size in
                    let scale = min(size.width / glyph.width, size.height / glyph.height)
                    context.translateBy(x: (size.width - glyph.width * scale) / 2, y: (size.height - glyph.height * scale) / 2)
                    context.scaleBy(x: scale, y: scale)
                    let ink = GraphicsContext.Shading.foreground
                    for shape in glyph.shapes {
                        if shape.fill { context.fill(shape.path, with: ink, style: FillStyle(eoFill: shape.evenOdd)) }
                        if let width = shape.stroke { context.stroke(shape.path, with: ink, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)) }
                    }
                }
                .accessibilityHidden(true)
            } else {
                Image(systemName: fallback).resizable().scaledToFit().padding(1)
            }
        }
        .task(id: id) {
            glyph = nil
            guard let id, let base = model.serverBaseURL else { return }
            glyph = await IconLibrary.shared.glyph(id, base: base)
        }
    }
}

/// The server's icon library: an index of names per set, then the SVG bodies
/// in chunks, cached for the session.
actor IconLibrary {
    static let shared = IconLibrary()

    struct Shape { let path: Path; let fill: Bool; let evenOdd: Bool; let stroke: CGFloat? }
    struct Glyph { let shapes: [Shape]; let width: CGFloat; let height: CGFloat }

    private struct Index: Decodable { let width: CGFloat; let height: CGFloat; let chunk: Int; let names: [String] }
    private enum Entry: Decodable {
        case body(String), sized(body: String, width: CGFloat?, height: CGFloat?)
        init(from decoder: Decoder) throws {
            if let body = try? decoder.singleValueContainer().decode(String.self) { self = .body(body); return }
            struct Sized: Decodable { let body: String; let width: CGFloat?; let height: CGFloat? }
            let sized = try Sized(from: decoder)
            self = .sized(body: sized.body, width: sized.width, height: sized.height)
        }
    }

    private var indexes: [String: (index: Index, positions: [String: Int])] = [:]
    private var chunks: [String: [String: Entry]] = [:]
    private var glyphs: [String: Glyph] = [:]

    func glyph(_ id: String, base: URL) async -> Glyph? {
        if let cached = glyphs[id] { return cached }
        let parts = id.split(separator: ":", maxSplits: 2).map(String.init)
        guard parts.count == 3, parts[0] == "icon", ["tabler", "simple-icons"].contains(parts[1]) else { return nil }
        let set = parts[1], name = parts[2]
        guard let (index, positions) = await loadIndex(set, base: base), let position = positions[name] else { return nil }
        let key = "\(set)/\(position / index.chunk)"
        if chunks[key] == nil, let url = Optional(base.appending(path: "icon-library/\(key).json")),
           let response = try? await URLSession.shared.data(from: url) {
            chunks[key] = try? JSONDecoder().decode([String: Entry].self, from: response.0)
        }
        guard let entry = chunks[key]?[name] else { return nil }
        let glyph: Glyph = switch entry {
        case .body(let body): SVGGlyph.parse(body, width: index.width, height: index.height)
        case .sized(let body, let width, let height): SVGGlyph.parse(body, width: width ?? index.width, height: height ?? index.height)
        }
        glyphs[id] = glyph
        return glyph
    }

    private func loadIndex(_ set: String, base: URL) async -> (Index, [String: Int])? {
        if let cached = indexes[set] { return cached }
        guard let url = Optional(base.appending(path: "icon-library/\(set)/index.json")),
              let response = try? await URLSession.shared.data(from: url),
              let index = try? JSONDecoder().decode(Index.self, from: response.0) else { return nil }
        let entry = (index, Dictionary(index.names.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first }))
        indexes[set] = entry
        return entry
    }
}

/// The subset of SVG the icon sets use: `<path>` elements, optionally inside
/// `<g>`, painted with fill or stroke.
enum SVGGlyph {
    static func parse(_ body: String, width: CGFloat, height: CGFloat) -> IconLibrary.Glyph {
        var shapes: [IconLibrary.Shape] = []
        var groups: [[String: String]] = []
        let tag = #/<(\/?)(\w+)([^>]*?)(\/?)>/#
        for match in body.matches(of: tag) {
            let closing = !match.1.isEmpty, name = String(match.2), selfClosing = !match.4.isEmpty
            if name == "g" {
                if closing { _ = groups.popLast() } else if !selfClosing { groups.append(attributes(String(match.3))) }
                continue
            }
            guard name == "path", !closing else { continue }
            var attrs: [String: String] = [:]
            for group in groups { attrs.merge(group) { _, new in new } }
            attrs.merge(attributes(String(match.3))) { _, new in new }
            guard let d = attrs["d"] else { continue }
            let fill = attrs["fill"] ?? "currentColor"
            let stroke = attrs["stroke"].flatMap { $0 == "none" ? nil : $0 }
            shapes.append(.init(path: SVGPath.path(d), fill: fill != "none", evenOdd: attrs["fill-rule"] == "evenodd",
                                stroke: stroke == nil ? nil : CGFloat(Double(attrs["stroke-width"] ?? "1") ?? 1)))
        }
        return .init(shapes: shapes, width: width, height: height)
    }

    private static func attributes(_ text: String) -> [String: String] {
        var result: [String: String] = [:]
        for match in text.matches(of: #/([\w:-]+)="([^"]*)"/#) { result[String(match.1)] = String(match.2) }
        return result
    }
}

/// SVG path data (`d`) to a SwiftUI Path, arcs included.
enum SVGPath {
    static func path(_ d: String) -> Path {
        var path = Path()
        var scanner = Tokens(d)
        var current = CGPoint.zero, start = CGPoint.zero
        var lastControl: CGPoint?, lastCommand: Character = " "
        var command: Character = "M"

        while let next = scanner.nextCommandOrNumber() {
            if case .command(let c) = next { command = c } else { scanner.pushBack() }
            let relative = command.isLowercase
            func point() -> CGPoint? {
                guard let x = scanner.number(), let y = scanner.number() else { return nil }
                return relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
            }
            switch command.uppercased().first! {
            case "M":
                guard let p = point() else { return path }
                path.move(to: p); current = p; start = p
                command = relative ? "l" : "L" // further pairs are lines
                lastControl = nil
            case "L":
                guard let p = point() else { return path }
                path.addLine(to: p); current = p; lastControl = nil
            case "H":
                guard let x = scanner.number() else { return path }
                current = CGPoint(x: relative ? current.x + x : x, y: current.y); path.addLine(to: current); lastControl = nil
            case "V":
                guard let y = scanner.number() else { return path }
                current = CGPoint(x: current.x, y: relative ? current.y + y : y); path.addLine(to: current); lastControl = nil
            case "C":
                guard let c1 = point(), let c2 = point(), let p = point() else { return path }
                path.addCurve(to: p, control1: c1, control2: c2); lastControl = c2; current = p
            case "S":
                guard let c2 = point(), let p = point() else { return path }
                let c1 = "CScs".contains(lastCommand) ? reflect(lastControl, about: current) : current
                path.addCurve(to: p, control1: c1, control2: c2); lastControl = c2; current = p
            case "Q":
                guard let c = point(), let p = point() else { return path }
                path.addQuadCurve(to: p, control: c); lastControl = c; current = p
            case "T":
                guard let p = point() else { return path }
                let c = "QTqt".contains(lastCommand) ? reflect(lastControl, about: current) : current
                path.addQuadCurve(to: p, control: c); lastControl = c; current = p
            case "A":
                guard let rx = scanner.number(), let ry = scanner.number(), let rotation = scanner.number(),
                      let large = scanner.flag(), let sweep = scanner.flag(), let p = point() else { return path }
                arc(&path, from: current, to: p, rx: rx, ry: ry, rotation: rotation, large: large, sweep: sweep)
                current = p; lastControl = nil
            case "Z":
                path.closeSubpath(); current = start; lastControl = nil
            default:
                return path
            }
            lastCommand = command
        }
        return path
    }

    private static func reflect(_ point: CGPoint?, about center: CGPoint) -> CGPoint {
        guard let point else { return center }
        return CGPoint(x: 2 * center.x - point.x, y: 2 * center.y - point.y)
    }

    /// Endpoint arc to cubic curves (SVG 1.1, appendix F.6).
    private static func arc(_ path: inout Path, from p0: CGPoint, to p1: CGPoint, rx rxIn: CGFloat, ry ryIn: CGFloat,
                            rotation: CGFloat, large: Bool, sweep: Bool) {
        var rx = abs(rxIn), ry = abs(ryIn)
        guard rx > 0, ry > 0, p0 != p1 else { path.addLine(to: p1); return }
        let phi = rotation * .pi / 180, cosPhi = cos(phi), sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy, y1 = -sinPhi * dx + cosPhi * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 { rx *= sqrt(lambda); ry *= sqrt(lambda) }
        let numerator = max(0, rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1)
        var factor = sqrt(numerator / (rx * rx * y1 * y1 + ry * ry * x1 * x1))
        if large == sweep { factor = -factor }
        let cx1 = factor * rx * y1 / ry, cy1 = -factor * ry * x1 / rx
        let cx = cosPhi * cx1 - sinPhi * cy1 + (p0.x + p1.x) / 2
        let cy = sinPhi * cx1 + cosPhi * cy1 + (p0.y + p1.y) / 2
        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let sign: CGFloat = ux * vy - uy * vx < 0 ? -1 : 1
            let dot = (ux * vx + uy * vy) / (hypot(ux, uy) * hypot(vx, vy))
            return sign * acos(min(1, max(-1, dot)))
        }
        let theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
        var delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
        if !sweep && delta > 0 { delta -= 2 * .pi } else if sweep && delta < 0 { delta += 2 * .pi }
        let segments = max(1, Int(ceil(abs(delta) / (.pi / 2))))
        let step = delta / CGFloat(segments)
        let k = 4 / 3 * tan(step / 4)
        func onEllipse(_ t: CGFloat) -> CGPoint {
            CGPoint(x: cx + rx * cos(t) * cosPhi - ry * sin(t) * sinPhi, y: cy + rx * cos(t) * sinPhi + ry * sin(t) * cosPhi)
        }
        func derivative(_ t: CGFloat) -> CGPoint {
            CGPoint(x: -rx * sin(t) * cosPhi - ry * cos(t) * sinPhi, y: -rx * sin(t) * sinPhi + ry * cos(t) * cosPhi)
        }
        var t = theta1
        for index in 0..<segments {
            let t2 = t + step
            let a = onEllipse(t), b = index == segments - 1 ? p1 : onEllipse(t2)
            let da = derivative(t), db = derivative(t2)
            path.addCurve(to: b, control1: CGPoint(x: a.x + k * da.x, y: a.y + k * da.y), control2: CGPoint(x: b.x - k * db.x, y: b.y - k * db.y))
            t = t2
        }
    }

    /// Commands and numbers in path data, including the compact forms the
    /// icon sets use (`.5.5`, `1-2`, arc flags written as `01`).
    struct Tokens {
        enum Token { case command(Character), number(CGFloat) }
        private let chars: [Character]
        private var position = 0
        private var previous = 0

        init(_ text: String) { chars = Array(text) }

        private mutating func skipSeparators() {
            while position < chars.count, chars[position] == " " || chars[position] == "," || chars[position].isNewline || chars[position] == "\t" { position += 1 }
        }

        mutating func nextCommandOrNumber() -> Token? {
            skipSeparators()
            previous = position
            guard position < chars.count else { return nil }
            let c = chars[position]
            if c.isLetter && c != "e" && c != "E" { position += 1; return .command(c) }
            return number().map { .number($0) }
        }

        mutating func pushBack() { position = previous }

        mutating func number() -> CGFloat? {
            skipSeparators()
            let begin = position
            if position < chars.count, chars[position] == "-" || chars[position] == "+" { position += 1 }
            var dot = false
            while position < chars.count {
                let c = chars[position]
                if c.isNumber { position += 1 }
                else if c == "." && !dot { dot = true; position += 1 }
                else if (c == "e" || c == "E"), position + 1 < chars.count, chars[position + 1].isNumber || chars[position + 1] == "-" { position += 2 }
                else { break }
            }
            guard position > begin else { return nil }
            return Double(String(chars[begin..<position])).map { CGFloat($0) }
        }

        mutating func flag() -> Bool? {
            skipSeparators()
            guard position < chars.count, chars[position] == "0" || chars[position] == "1" else { return nil }
            defer { position += 1 }
            return chars[position] == "1"
        }
    }
}
