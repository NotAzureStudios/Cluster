import SwiftUI

/// A note's Markdown for reading: headings, lists, tasks, quotes, tables, pictures and styled words.
struct NoteReader: View {
    let markdown: String
    /// Where the note's pictures are; without it they're left out.
    var media: ((String) -> URL)?
    /// Ticks the task on a line of the text.
    var toggle: ((Int) -> Void)?
    var play: ((String) -> Void)?
    /// Blocks read already, in place of the Markdown.
    var given: [Block]?

    enum Block: Equatable {
        case text(String), quote(String), code(String), rule
        case heading(Int, String)
        case list([Item])
        case table(header: [String], rows: [[String]])
        case media(id: String, caption: String, video: Bool, width: Int, align: String)
    }
    struct Item: Equatable {
        let depth: Int
        /// "•" or the item's number.
        let marker: String
        let checked: Bool?
        let text: String
        /// Which line of the note it is.
        let line: Int
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array((given ?? Self.blocks(markdown)).enumerated()), id: \.offset) { _, block in view(block) }
        }
    }

    @ViewBuilder private func view(_ block: Block) -> some View {
        switch block {
        case .text(let text): line(text)
        case .heading(let level, let text):
            Text(NoteInline.text(text)).font(level == 1 ? Brand.font(24, .bold, relativeTo: .title2) : level == 2 ? Brand.font(20, .bold, relativeTo: .title3) : Brand.font(17, .bold, relativeTo: .headline))
                .frame(maxWidth: .infinity, alignment: .leading).padding(.top, level == 3 ? 2 : 6).accessibilityAddTraits(.isHeader)
        case .quote(let text):
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "quote.opening").font(.system(size: 13, weight: .bold)).foregroundStyle(Color.clusterAccent).padding(.top, 3)
                line(text).foregroundStyle(.secondary)
            }
            .padding(12)
            .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        case .code(let text):
            ScrollView(.horizontal, showsIndicators: false) { Text(text).font(.system(size: 14, design: .monospaced)).padding(12) }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        case .rule: Divider().padding(.vertical, 4)
        case .list(let items): VStack(alignment: .leading, spacing: 7) { ForEach(Array(items.enumerated()), id: \.offset) { _, item in row(item) } }
        case .table(let header, let rows): table(header, rows)
        case .media(let id, let caption, let video, let width, let align): figure(id, caption, video, width, align)
        }
    }

    private func line(_ text: String) -> some View { Text(NoteInline.text(text)).frame(maxWidth: .infinity, alignment: .leading) }

    private func row(_ item: Item) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let checked = item.checked {
                Button { toggle?(item.line) } label: {
                    Image(systemName: checked ? "checkmark.circle.fill" : "circle").font(.system(size: 18)).foregroundStyle(checked ? Color.clusterAccent : Color.secondary)
                }
                .buttonStyle(.plain)
                .disabled(toggle == nil)
                .accessibilityLabel(checked ? "Done" : "Not done")
            } else {
                Text(item.marker).foregroundStyle(Color.clusterAccent).frame(minWidth: 14, alignment: .trailing).monospacedDigit()
            }
            line(item.text).strikethrough(item.checked == true).foregroundStyle(item.checked == true ? .secondary : .primary)
        }
        .padding(.leading, CGFloat(item.depth) * 20)
    }

    @ViewBuilder private func figure(_ id: String, _ caption: String, _ video: Bool, _ width: Int, _ align: String) -> some View {
        if let media {
            VStack(spacing: 5) {
                if video {
                    Button { play?(media(id).absoluteString) } label: {
                        ZStack { Color.black.opacity(0.85); Image(systemName: "play.circle.fill").font(.system(size: 46)).foregroundStyle(.white) }.aspectRatio(16 / 9, contentMode: .fit)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Play \(caption.nonEmpty ?? "video")")
                } else {
                    AsyncImage(url: media(id)) { $0.resizable().scaledToFit() } placeholder: { Color.primary.opacity(0.05).frame(height: 160) }
                        .accessibilityLabel(caption.nonEmpty ?? "Picture")
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            // A narrow picture on a page is still readable on a phone at half its width or more.
            .containerRelativeFrame(.horizontal) { length, _ in max(140, (length - 32) * CGFloat(max(width, 50)) / 100) }
            .frame(maxWidth: .infinity, alignment: align == "left" ? .leading : align == "right" ? .trailing : .center)
            if let caption = caption.nonEmpty { Text(caption).font(.cFootnote).foregroundStyle(.secondary).frame(maxWidth: .infinity) }
        }
    }

    private func table(_ header: [String], _ rows: [[String]]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                cells(header, header: true)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    Divider().gridCellUnsizedAxes(.horizontal)
                    cells((0..<header.count).map { $0 < row.count ? row[$0] : "" }, header: false)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(.quaternary))
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }

    private func cells(_ cells: [String], header: Bool) -> some View {
        GridRow {
            ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                Text(NoteInline.text(cell))
                    .fontWeight(header ? .semibold : .regular)
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .frame(minWidth: 72, maxWidth: .infinity, alignment: .leading)
                    .background(header ? Color.primary.opacity(0.06) : .clear)
            }
        }
    }

    // MARK: Reading the Markdown

    /// The same dialect the web writes (`note-schema.ts`).
    static func blocks(_ markdown: String) -> [Block] {
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [Block] = []
        var text: [String] = []
        func flush() {
            let joined = text.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty { blocks.append(.text(joined)) }
            text = []
        }
        var i = 0
        while i < lines.count {
            let line = lines[i], bare = line.trimmingCharacters(in: .whitespaces)
            if bare.hasPrefix("```") {
                flush()
                var code: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") { code.append(lines[i]); i += 1 }
                blocks.append(.code(code.joined(separator: "\n")))
            } else if bare.isEmpty {
                flush()
            } else if let found = line.firstMatch(of: #/^(#{1,6})\s+(.*)$/#) {
                flush()
                blocks.append(.heading(min(3, found.1.count), String(found.2)))
            } else if bare.firstMatch(of: #/^(-{3,}|\*{3,}|_{3,})$/#) != nil {
                flush()
                blocks.append(.rule)
            } else if let found = line.firstMatch(of: #/^!\[([^\]]*)\]\(library:([A-Za-z0-9_-]{8,128})\)(?:\{([a-z0-9% ]*)\})?\s*$/#) {
                flush()
                let words = (found.3.map(String.init) ?? "").split(separator: " ").map(String.init)
                blocks.append(.media(id: String(found.2), caption: String(found.1), video: words.contains("video"), width: words.lazy.compactMap { $0.hasSuffix("%") ? Int($0.dropLast()) : nil }.first ?? 100, align: words.first { ["left", "right"].contains($0) } ?? "center"))
            } else if line.hasPrefix(">") {
                flush()
                var quote: [String] = []
                while i < lines.count, lines[i].hasPrefix(">") { quote.append(lines[i].replacingOccurrences(of: #"^>\s?"#, with: "", options: .regularExpression)); i += 1 }
                blocks.append(.quote(quote.joined(separator: "\n")))
                continue
            } else if i + 1 < lines.count, line.contains("|"), isRule(lines[i + 1]) {
                flush()
                let header = cells(line)
                var rows: [[String]] = []
                i += 2
                while i < lines.count, lines[i].contains("|"), !lines[i].trimmingCharacters(in: .whitespaces).isEmpty { rows.append(cells(lines[i])); i += 1 }
                blocks.append(.table(header: header, rows: rows))
                continue
            } else if listItem(line, i) != nil {
                flush()
                var items: [Item] = []
                while i < lines.count, let item = listItem(lines[i], i) { items.append(item); i += 1 }
                blocks.append(.list(items))
                continue
            } else {
                text.append(line)
            }
            i += 1
        }
        flush()
        return blocks
    }

    static func listItem(_ line: String, _ index: Int) -> Item? {
        guard let found = line.firstMatch(of: #/^(\s*)([-*•]|\d{1,4}[.)])\s+(?:\[([ xX])\]\s*)?(.*)$/#) else { return nil }
        let indent = found.1.reduce(0) { $0 + ($1 == "\t" ? 2 : 1) }, mark = String(found.2)
        return Item(depth: min(6, indent / 2), marker: mark.first?.isNumber == true ? "\(mark.dropLast())." : "•", checked: found.3.map { $0.lowercased() == "x" }, text: String(found.4), line: index)
    }

    /// The note with one task ticked or unticked.
    static func toggling(_ text: String, line: Int) -> String {
        var lines = text.components(separatedBy: "\n")
        guard lines.indices.contains(line), let box = lines[line].range(of: #"\[[ xX]\]"#, options: .regularExpression) else { return text }
        lines[line].replaceSubrange(box, with: lines[line][box].lowercased() == "[x]" ? "[ ]" : "[x]")
        return lines.joined(separator: "\n")
    }

    static func isRule(_ line: String) -> Bool {
        line.contains("|") && line.contains("-") && line.range(of: #"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$"#, options: .regularExpression) != nil
    }

    static func cells(_ line: String) -> [String] {
        var body = line.trimmingCharacters(in: .whitespaces)
        if body.hasPrefix("|") { body.removeFirst() }
        if body.hasSuffix("|") && !body.hasSuffix("\\|") { body.removeLast() }
        let marker = "\u{1}"
        return body.replacingOccurrences(of: "\\|", with: marker).components(separatedBy: "|")
            .map { $0.replacingOccurrences(of: marker, with: "|").trimmingCharacters(in: .whitespaces) }
    }
}

/// The words inside a line: bold, links, highlights, styled spans and suggested edits.
enum NoteInline {
    static let colors: [String: Color] = ["red": .red, "orange": .orange, "yellow": .yellow, "green": .green, "blue": .blue, "purple": .purple, "gray": .gray]
    private static let pattern = try? NSRegularExpression(pattern: #"\{\+s[a-z0-9]{8}:([\s\S]+?)\+\}|\{-s[a-z0-9]{8}:([\s\S]+?)-\}|\[([^\[\]]+)\]\{([a-zA-Z0-9#\- ]+)\}|\[([^\[\]]+)\]\(((?:https?:|mailto:)[^\s)]+)\)|`([^`\n]+)`|==([^\n]+?)==|\*\*([^\n]+?)\*\*|~~([^\n]+?)~~|\*([^*\n]+)\*|_([^_\n]+)_(?![A-Za-z0-9])|(https?://[^\s<>()\]]+)"#)

    static func text(_ source: String) -> AttributedString { read(source.replacingOccurrences(of: "\u{200b}", with: ""), AttributeContainer(), []) }

    private static func read(_ source: String, _ style: AttributeContainer, _ intent: InlinePresentationIntent) -> AttributedString {
        func plain(_ text: String) -> AttributedString {
            var piece = AttributedString(text)
            piece.mergeAttributes(style)
            if !intent.isEmpty { piece.inlinePresentationIntent = intent }
            return piece
        }
        let whole = source as NSString
        guard let pattern, let found = pattern.firstMatch(in: source, range: NSRange(location: 0, length: whole.length)) else { return plain(source) }
        func part(_ index: Int) -> String? { found.range(at: index).location == NSNotFound ? nil : whole.substring(with: found.range(at: index)) }
        var inner = style, deeper = intent
        let middle: AttributedString
        if let added = part(1) { inner.foregroundColor = .green; inner.underlineStyle = .single; middle = read(added.replacingOccurrences(of: "↵", with: "\n"), inner, intent) }
        else if let removed = part(2) { inner.foregroundColor = .red; inner.strikethroughStyle = .single; middle = read(removed, inner, intent) }
        else if let styled = part(3), let tokens = part(4) {
            for token in tokens.split(separator: " ").map(String.init) {
                if token.hasPrefix("hl-") { let name = String(token.dropFirst(3)); inner.backgroundColor = (colors[name] ?? Color(hex: name) ?? .yellow).opacity(0.35) }
                else if token.hasSuffix("px"), let size = Double(token.dropLast(2)) { inner.font = .system(size: size) }
                else if let color = colors[token] ?? Color(hex: token) { inner.foregroundColor = color }
            }
            middle = read(styled, inner, intent)
        }
        else if let label = part(5), let address = part(6) { inner.link = URL(string: address); inner.foregroundColor = .clusterAccent; middle = read(label, inner, intent) }
        else if let code = part(7) { deeper.insert(.code); inner.backgroundColor = Color.primary.opacity(0.08); var piece = AttributedString(code); piece.mergeAttributes(inner); piece.inlinePresentationIntent = deeper; middle = piece }
        else if let marked = part(8) { inner.backgroundColor = Color.yellow.opacity(0.35); middle = read(marked, inner, intent) }
        else if let bold = part(9) { deeper.insert(.stronglyEmphasized); middle = read(bold, inner, deeper) }
        else if let struck = part(10) { deeper.insert(.strikethrough); middle = read(struck, inner, deeper) }
        else if let italic = part(11) ?? part(12) { deeper.insert(.emphasized); middle = read(italic, inner, deeper) }
        else { let address = part(13) ?? ""; inner.link = URL(string: address); inner.foregroundColor = .clusterAccent; var piece = AttributedString(address); piece.mergeAttributes(inner); middle = piece }
        return plain(whole.substring(to: found.range.location)) + middle + read(whole.substring(from: NSMaxRange(found.range)), style, intent)
    }
}
