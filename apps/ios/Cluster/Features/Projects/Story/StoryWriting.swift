import SwiftUI
import UIKit

/// The names a scene knows, and the lines they speak: "Mara: Where's the raft?"
final class StoryNames: Equatable {
    struct Member: Decodable, Identifiable, Equatable { let id: String; let kind: String; let name: String; let aliases: [String]; let color: String?; var tint: Color { (Color(hex: color) ?? .clusterAccent).forText } }
    let members: [Member]
    private let known: [String: Member]
    /// A name, maybe a direction in brackets, then a colon. Capitals count even for someone not in the cast yet.
    let cue: NSRegularExpression
    let mention: NSRegularExpression?

    init(_ members: [Member]) {
        self.members = members
        var known: [String: Member] = [:]
        for member in members { for name in [member.name] + member.aliases where name.count > 1 && known[name.lowercased()] == nil { known[name.lowercased()] = member } }
        self.known = known
        let names = known.keys.sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern).joined(separator: "|")
        let capitals = #"(?-i:\p{Lu}[\p{Lu}\d .'-]{1,38})"#
        cue = try! NSRegularExpression(pattern: #"^([*_\s]*)("# + (names.isEmpty ? capitals : names + "|" + capitals) + #")([*_]*\s*(?:\([^)\n]{1,60}\))?\s*:)"#, options: [.anchorsMatchLines, .caseInsensitive])
        mention = names.isEmpty ? nil : try? NSRegularExpression(pattern: #"(?<![\p{L}\p{N}])("# + names + #")(?![\p{L}\p{N}])"#, options: [.caseInsensitive])
    }
    static func == (a: StoryNames, b: StoryNames) -> Bool { a.members == b.members }

    func member(_ name: String) -> Member? { known[name.trimmingCharacters(in: .whitespaces).lowercased()] }
    var characters: [Member] { members.filter { $0.kind == "character" } }

    /// Who says a line, how, and what; nil for a line nobody speaks.
    func spoken(_ line: String) -> (name: String, member: Member?, how: String?, words: String)? {
        let whole = line as NSString
        guard let found = cue.firstMatch(in: line, range: NSRange(location: 0, length: whole.length)) else { return nil }
        let name = whole.substring(with: found.range(at: 2)).trimmingCharacters(in: .whitespaces), rest = whole.substring(with: found.range(at: 3))
        return (member(name)?.name ?? name, member(name), rest.firstMatch(of: #/\(([^)]*)\)/#).map { String($0.1) }, whole.substring(from: NSMaxRange(found.range)).trimmingCharacters(in: .whitespaces))
    }
    /// Characters whose name starts with what's typed on the line; everyone on an empty one.
    func suggestions(for typed: String) -> [Member] {
        let typed = typed.replacingOccurrences(of: "\u{200b}", with: "").trimmingCharacters(in: .whitespaces).lowercased()
        guard !typed.contains(":"), typed.count <= 40 else { return [] }
        return typed.isEmpty ? characters : characters.filter { member in ([member.name] + member.aliases).contains { $0.lowercased().hasPrefix(typed) } }
    }
}

/// A script as rows: what's said, with what's on screen beside it.
enum ScriptText {
    struct Row: Equatable { var said: String; var shown: String; var section: String }
    /// A normal speaking pace, in words a minute.
    static let pace = 150

    static func rows(_ markdown: String) -> [Row] {
        var rows: [Row] = [], section = ""
        for block in NoteReader.blocks(markdown) {
            switch block {
            case .heading(_, let text): section = plain(text)
            case .quote(let text):
                let shown = plain(text)
                if let last = rows.last, last.shown.isEmpty, last.section == section { rows[rows.count - 1].shown = shown } else { rows.append(Row(said: "", shown: shown, section: section)) }
            case .text(let text): rows.append(Row(said: plain(text), shown: "", section: section))
            case .list(let items): rows.append(Row(said: items.map { plain($0.text) }.joined(separator: "\n"), shown: "", section: section))
            default: break
            }
        }
        return rows.filter { !$0.said.isEmpty || !$0.shown.isEmpty }
    }
    static func words(_ text: String) -> Int { text.split { $0.isWhitespace }.count }
    static func spoken(_ markdown: String) -> Int { rows(markdown).reduce(0) { $0 + words($1.said) } }
    static func clock(_ words: Int) -> String { let seconds = Int((Double(words) / Double(pace) * 60).rounded()); return "\(seconds / 60):" + String(format: "%02d", seconds % 60) }
    private static func plain(_ text: String) -> String { String(NoteInline.text(text).characters).trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// A scene to read: who speaks over what they say, and everything else as it's written.
struct SceneReader: View {
    let markdown: String
    let names: StoryNames
    var media: ((String) -> URL)?
    var toggle: ((Int) -> Void)?
    var play: ((String) -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(NoteReader.blocks(markdown).enumerated()), id: \.offset) { _, block in
                if case .text(let text) = block {
                    ForEach(Array(text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in row(line) }
                } else { NoteReader(markdown: "", media: media, toggle: toggle, play: play, given: [block]) }
            }
        }
    }

    @ViewBuilder private func row(_ line: String) -> some View {
        if let said = names.spoken(line) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(said.name).font(.cCaption).bold().foregroundStyle(said.member?.tint ?? .clusterAccent)
                    if let how = said.how { Text(how).font(.cCaption).foregroundStyle(.secondary) }
                }
                Text(NoteInline.text(said.words)).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.leading, 14)
            .accessibilityElement(children: .combine)
        } else {
            Text(NoteInline.text(line)).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A script to read: each section with the time it starts, what's said, and what's on screen.
struct ScriptReader: View {
    @Environment(\.horizontalSizeClass) private var width
    let markdown: String

    private struct Line: Identifiable { let id: Int; let section: String?; let at: Int; let row: ScriptText.Row }
    private var lines: [Line] {
        var said = 0, section = ""
        return ScriptText.rows(markdown).enumerated().map { index, row in
            let line = Line(id: index, section: row.section != section ? row.section : nil, at: said, row: row)
            section = row.section
            said += ScriptText.words(row.said)
            return line
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(lines) { line in
                if let section = line.section?.nonEmpty {
                    HStack(alignment: .firstTextBaseline) {
                        Text(section).font(Brand.font(19, .bold, relativeTo: .title3)).accessibilityAddTraits(.isHeader)
                        Spacer()
                        Text(ScriptText.clock(line.at)).font(.cCaption).monospacedDigit().foregroundStyle(.secondary)
                    }
                    .padding(.top, line.id == 0 ? 0 : 10)
                }
                let sides = width == .regular ? AnyLayout(HStackLayout(alignment: .top, spacing: 16)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                sides {
                    if !line.row.said.isEmpty || width == .regular { Text(line.row.said).frame(maxWidth: .infinity, alignment: .leading) }
                    if !line.row.shown.isEmpty || width == .regular {
                        Group {
                            if !line.row.shown.isEmpty {
                                Label { Text(line.row.shown).frame(maxWidth: .infinity, alignment: .leading) } icon: { Image(systemName: "film").foregroundStyle(Color.clusterAccent) }
                                    .font(.cFootnote)
                                    .padding(10)
                                    .background(Color.clusterAccent.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .accessibilityLabel("On screen: \(line.row.shown)")
                            } else { Color.clear.frame(height: 1) }
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
            }
        }
    }
}

/// Above the writing: whether it can still change, and asking for its review.
struct ScriptBar: View {
    enum Step { case lock, draft, ask(String) }
    let script: NoteScript
    let review: ProjectParts.Review?
    let canWrite: Bool
    let act: (Step) async -> Void
    @State private var busy = false

    var body: some View {
        let waiting = script.status == "review" || (review?.latest?.status == "waiting" && review?.latest?.subjectId == script.id)
        if waiting || script.status == "locked" || canWrite {
            HStack(spacing: 10) {
                if script.status == "locked" { Label("Locked", systemImage: "lock.fill").foregroundStyle(.secondary) } else if waiting { Label("In review", systemImage: "clock").foregroundStyle(.orange) }
                Spacer(minLength: 0)
                if busy { ProgressView() }
                else if canWrite {
                    if script.status == "locked" { button("New draft", "pencil") { .draft } }
                    else if !waiting {
                        if let review { button("Ask for review", "person.fill.checkmark") { .ask(review.key) } }
                        button("Lock", "lock") { .lock }
                    }
                }
            }
            .font(.cCaption)
            .padding(.horizontal, 16)
            .frame(minHeight: 34)
        }
    }
    private func button(_ label: String, _ icon: String, _ step: @escaping () -> Step) -> some View {
        Button(label, systemImage: icon) { busy = true; Task { await act(step()); busy = false } }.glassButton().controlSize(.small)
    }
}

/// Above the keyboard in a scene: who speaks next.
struct SpeakerBar: View {
    let typing: NoteTyping

    var body: some View {
        let people = typing.speakers
        if typing.active, !people.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(people) { member in
                        Button(member.name) { typing.speak(member.name) }
                            .font(.cCaption).foregroundStyle(member.tint)
                            .padding(.horizontal, 12).frame(height: 30)
                            .background(member.tint.opacity(0.15), in: Capsule())
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(member.name) says")
                    }
                }
                .padding(.horizontal, 12)
            }
            .padding(.vertical, 5)
            .background(.bar)
        }
    }
}

/// Which shots become cards. Ones that are cards already start off.
struct ShotsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let scriptId: String
    let markdown: String
    var made: Set<String> = []
    let done: (String) -> Void
    @State private var off: Set<Int>?
    @State private var busy = false
    @State private var error: String?

    private var shots: [ScriptText.Row] { Array(ScriptText.rows(markdown).filter { !$0.shown.isEmpty }.prefix(100)) }
    private func name(_ shot: ScriptText.Row) -> String { String(shot.shown.replacingOccurrences(of: "\n", with: " ").prefix(200)) }

    var body: some View {
        let shots = shots, skipped = off ?? Set(shots.indices.filter { made.contains(name(shots[$0])) }), chosen = shots.indices.filter { !skipped.contains($0) }
        NavigationStack {
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                if shots.isEmpty { EmptyNote(text: "Nothing is on screen in this script yet") }
                ForEach(shots.indices, id: \.self) { index in
                    Button { var next = skipped; if next.remove(index) == nil { next.insert(index) }; off = next } label: {
                        HStack(spacing: 12) {
                            Image(systemName: skipped.contains(index) ? "circle" : "checkmark.circle.fill").font(.system(size: 20)).foregroundStyle(skipped.contains(index) ? Color.secondary : .clusterAccent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(name(shots[index]))
                                Text([shots[index].section.nonEmpty, shots[index].said.nonEmpty.map { ScriptText.clock(ScriptText.words($0)) }].compactMap { $0 }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(skipped.contains(index) ? [] : .isSelected)
                }
            }
            .navigationTitle("Shots to cards")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button(chosen.count == 1 ? "Make 1 card" : "Make \(chosen.count) cards") { Task { await make(chosen.map { shots[$0] }) } }.disabled(busy || chosen.isEmpty) }
            }
        }
    }

    private func make(_ rows: [ScriptText.Row]) async {
        busy = true
        defer { busy = false }
        do {
            let cards = try await StoryActions(client: model.client).cards(from: scriptId, rows.map { row in
                let about = [row.section.nonEmpty, row.said.nonEmpty].compactMap { $0 }.joined(separator: "\n\n")
                return about.isEmpty ? ["title": name(row)] : ["title": name(row), "description": String(about.prefix(4000))]
            })
            dismiss()
            done(cards.cardIds.count == 1 ? "Card added to \(cards.boardName)" : "\(cards.cardIds.count) cards added to \(cards.boardName)")
        } catch { self.error = error.localizedDescription }
    }
}
