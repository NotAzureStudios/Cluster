import SwiftUI

/// A note's Markdown for reading: text as it reads today, and pipe tables as tables.
struct NoteReader: View {
    let markdown: String

    enum Block: Equatable { case text(String), table(header: [String], rows: [[String]]) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(Self.blocks(markdown).enumerated()), id: \.offset) { _, block in
                switch block {
                case .text(let text):
                    Text(Format.markdown(text)).frame(maxWidth: .infinity, alignment: .leading)
                case .table(let header, let rows):
                    ScrollView(.horizontal, showsIndicators: false) {
                        Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                            row(header, header: true)
                            ForEach(Array(rows.enumerated()), id: \.offset) { _, cells in
                                Divider().gridCellUnsizedAxes(.horizontal)
                                row((0..<header.count).map { $0 < cells.count ? cells[$0] : "" }, header: false)
                            }
                        }
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(.quaternary))
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                }
            }
        }
    }

    private func row(_ cells: [String], header: Bool) -> some View {
        GridRow {
            ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                Text(Format.markdown(cell))
                    .fontWeight(header ? .semibold : .regular)
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .frame(minWidth: 72, alignment: .leading)
            }
        }
        .background(header ? Color.primary.opacity(0.06) : .clear)
    }

    /// Splits Markdown into text runs and pipe tables (a `| --- |` rule under a header row).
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
            if i + 1 < lines.count, lines[i].contains("|"), isRule(lines[i + 1]) {
                flush()
                let header = cells(lines[i])
                var rows: [[String]] = []
                i += 2
                while i < lines.count, lines[i].contains("|"), !lines[i].trimmingCharacters(in: .whitespaces).isEmpty {
                    rows.append(cells(lines[i])); i += 1
                }
                blocks.append(.table(header: header, rows: rows))
                continue
            }
            text.append(lines[i]); i += 1
        }
        flush()
        return blocks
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
