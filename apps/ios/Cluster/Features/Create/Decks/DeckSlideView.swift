import SwiftUI

/// A slide at any width. Positions are percents and text is sized for a 1600-wide slide, as on the web.
struct DeckSlideView: View {
    let slide: DeckSlide
    let deck: DeckDocument
    let width: CGFloat
    var placeholders = false
    let media: (String) -> URL

    private var scale: CGFloat { width / 1600 }
    private var height: CGFloat { width / deck.ratio }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color(hex: slide.background ?? deck.theme.background) ?? .white
            ForEach(slide.elements) { element in
                DeckElementView(element: element, theme: deck.theme, scale: scale, placeholders: placeholders, media: media)
                    .frame(width: max(1, element.w / 100 * width), height: max(1, element.h / 100 * height), alignment: .topLeading)
                    .offset(x: element.x / 100 * width, y: element.y / 100 * height)
            }
        }
        .frame(width: width, height: height)
        .clipped()
    }
}

struct DeckElementView: View {
    let element: DeckElement
    let theme: DeckTheme
    let scale: CGFloat
    var placeholders = false
    let media: (String) -> URL

    private static let hints = ["title": "Add a title", "subtitle": "Add a subtitle", "body": "Add text", "caption": "Add a caption"]
    private var ink: Color { Color(hex: element.color) ?? (Color(hex: theme.text) ?? .black).opacity(element.role == "caption" ? 0.7 : 1) }
    private var accent: Color { Color(hex: theme.accent) ?? .clusterAccent }
    private var size: CGFloat { CGFloat(element.size ?? 28) * scale }

    var body: some View {
        switch element.kind {
        case "image": picture
        case "shape": shape
        default: words
        }
    }

    private func font(_ size: CGFloat) -> Font {
        let design: Font.Design = switch theme.font { case "serif": .serif; case "mono": .monospaced; case "rounded": .rounded; default: .default }
        let font = Font.system(size: max(1, size), weight: element.bold == true ? .bold : element.role == "title" ? .semibold : .regular, design: design)
        return element.italic == true ? font.italic() : font
    }

    @ViewBuilder private var words: some View {
        let text = element.text ?? "", side: HorizontalAlignment = element.align == "center" ? .center : element.align == "right" ? .trailing : .leading
        let frame = Alignment(horizontal: side, vertical: .top)
        if text.nonEmpty == nil {
            if placeholders { Text(Self.hints[element.role ?? "body"] ?? "Add text").font(font(size)).foregroundStyle(ink.opacity(0.38)).frame(maxWidth: .infinity, alignment: frame) }
        } else if element.bullets == true {
            VStack(alignment: .leading, spacing: size * 0.42) {
                ForEach(Array(text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in
                    if line.nonEmpty == nil { Color.clear.frame(height: size * 0.4) } else { bullet(line) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
            Text(text).font(font(size)).foregroundStyle(ink).lineSpacing(size * (element.role == "title" ? 0 : 0.14))
                .multilineTextAlignment(element.align == "center" ? .center : element.align == "right" ? .trailing : .leading)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: frame)
        }
    }

    private func bullet(_ line: String) -> some View {
        let inner = line.hasPrefix("  ") || line.hasPrefix("\t"), size = self.size * (inner ? 0.88 : 1), dot = size * 0.32
        let text = line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: #"^[-•*]\s+"#, with: "", options: .regularExpression)
        return HStack(alignment: .firstTextBaseline, spacing: size * 0.5) {
            Group { if inner { Circle().strokeBorder(accent, lineWidth: max(0.5, size * 0.08)) } else { Circle().fill(accent) } }
                .frame(width: dot, height: dot).alignmentGuide(.firstTextBaseline) { $0[.bottom] + size * 0.18 }
            Text(text).font(font(size)).foregroundStyle(ink).lineSpacing(size * 0.14)
        }
        .padding(.leading, inner ? size * 1.1 : 0)
    }

    @ViewBuilder private var picture: some View {
        if let id = element.mediaId {
            AsyncImage(url: media(id)) { image in
                if element.fit == "contain" { image.resizable().scaledToFit() } else { image.resizable().scaledToFill() }
            } placeholder: { accent.opacity(0.08) }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: 6 * scale))
            .contentShape(Rectangle())
        } else if placeholders {
            RoundedRectangle(cornerRadius: 12 * scale).strokeBorder((Color(hex: theme.text) ?? .black).opacity(0.28), style: StrokeStyle(lineWidth: max(1, 3 * scale), dash: [6, 4]))
                .overlay { Image(systemName: "photo.badge.plus").font(.system(size: max(12, 60 * scale))).foregroundStyle((Color(hex: theme.text) ?? .black).opacity(0.5)) }
        }
    }

    @ViewBuilder private var shape: some View {
        let fill = Color(hex: element.fill) ?? accent
        switch element.shape {
        case "ellipse": Ellipse().fill(fill)
        case "rounded": RoundedRectangle(cornerRadius: 24 * scale).fill(fill)
        case "line": Capsule().fill(fill)
        default: Rectangle().fill(fill)
        }
    }
}
