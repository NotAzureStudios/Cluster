import SwiftUI
import UIKit

/// The text view a note is typed in. It holds the note's Markdown as it is, and shows it the way it reads:
/// headings are big, bold is bold, and the marks themselves stay small and faint.
struct NoteTextView: UIViewRepresentable {
    @Binding var text: String
    let typing: NoteTyping

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 8, left: 12, bottom: 24, right: 12)
        view.keyboardDismissMode = .interactive
        view.alwaysBounceVertical = true
        view.text = text
        NoteStyle.apply(to: view, names: typing.names)
        typing.view = view
        typing.changed = { [weak coordinator = context.coordinator, weak view] in if let view { coordinator?.textViewDidChange(view) } }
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
        NoteStyle.apply(to: view, names: typing.names)
        view.selectedRange = NSRange(location: min(lower, new.count), length: max(0, min(upper, new.count) - min(lower, new.count)))
    }

    func makeCoordinator() -> Coordinator { Coordinator(text: $text, typing: typing) }

    final class Coordinator: NSObject, UITextViewDelegate {
        let text: Binding<String>
        let typing: NoteTyping
        init(text: Binding<String>, typing: NoteTyping) { self.text = text; self.typing = typing }

        func textViewDidChange(_ view: UITextView) {
            // Half-typed characters (Japanese, accents) are left alone until they're done.
            if view.markedTextRange == nil { NoteStyle.apply(to: view, names: typing.names) }
            text.wrappedValue = view.text
        }
        func textViewDidChangeSelection(_ view: UITextView) { typing.selection = view.selectedRange }
        func textViewDidBeginEditing(_ view: UITextView) { typing.active = true }
        func textViewDidEndEditing(_ view: UITextView) { typing.active = false }

        /// Return carries a list on, and ends it on an empty item.
        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText new: String) -> Bool {
            guard new == "\n", range.length == 0 else { return true }
            let whole = view.text as NSString, line = whole.lineRange(for: NSRange(location: range.location, length: 0))
            let before = whole.substring(with: NSRange(location: line.location, length: range.location - line.location))
            guard let found = before.firstMatch(of: #/^(\s*)([-*•]|(\d{1,4})[.)])\s+(\[[ xX]\]\s*)?(.*)$/#) else { return true }
            if found.5.isEmpty && range.location >= NSMaxRange(line) - (whole.substring(with: line).hasSuffix("\n") ? 1 : 0) {
                typing.replace(NSRange(location: line.location, length: range.location - line.location), with: "")
            } else {
                let mark = found.3.flatMap { Int($0) }.map { "\($0 + 1)." } ?? String(found.2)
                typing.replace(range, with: "\n\(found.1)\(mark) \(found.4 == nil ? "" : "[ ] ")")
            }
            return false
        }
    }
}

/// What the formatting buttons do to the text.
@MainActor @Observable
final class NoteTyping {
    @ObservationIgnored weak var view: UITextView?
    @ObservationIgnored var changed: () -> Void = {}
    var active = false
    var selection = NSRange(location: 0, length: 0)
    /// Who's in the story, when the note is a scene.
    var names: StoryNames? { didSet { if names != oldValue, let view { NoteStyle.apply(to: view, names: names) } } }

    private var text: NSString { (view?.text ?? "") as NSString }
    var selectedText: String { guard NSMaxRange(selection) <= text.length else { return "" }; return text.substring(with: selection) }
    private var line: NSRange { text.lineRange(for: NSRange(location: min(selection.location, text.length), length: min(selection.length, max(0, text.length - selection.location)))) }
    private var lineText: String { text.substring(with: line) }

    /// Puts text in through the keyboard's own way, so undo and everyone else's edits follow.
    func replace(_ range: NSRange, with new: String, select: NSRange? = nil) {
        guard let view, let from = view.position(from: view.beginningOfDocument, offset: range.location), let to = view.position(from: from, offset: range.length), let spot = view.textRange(from: from, to: to) else { return }
        view.replace(spot, withText: new)
        if let select { view.selectedRange = select }
        changed()
    }

    /// Wraps the selection in marks, or takes them off.
    func wrap(_ mark: String) {
        let size = (mark as NSString).length, range = selection
        guard NSMaxRange(range) <= text.length else { return }
        let inside = text.substring(with: range)
        if inside.hasPrefix(mark), inside.hasSuffix(mark), (inside as NSString).length >= size * 2 {
            let bare = String(inside.dropFirst(mark.count).dropLast(mark.count))
            replace(range, with: bare, select: NSRange(location: range.location, length: (bare as NSString).length))
        } else if range.location >= size, NSMaxRange(range) + size <= text.length, text.substring(with: NSRange(location: range.location - size, length: size)) == mark, text.substring(with: NSRange(location: NSMaxRange(range), length: size)) == mark {
            replace(NSRange(location: range.location - size, length: range.length + size * 2), with: inside, select: NSRange(location: range.location - size, length: range.length))
        } else {
            replace(range, with: mark + inside + mark, select: NSRange(location: range.location + size, length: range.length))
        }
    }

    var headingLevel: Int { min(3, Self.headed(lineText)) }
    /// Whatever a line starts with that makes it a heading, list item or quote.
    private static func bare(_ line: String) -> String { String(line.replacing(#/^\s*(#{1,6}\s+|>\s?|([-*•]|\d+[.)])\s+(\[[ xX]\]\s*)?)/#, with: "")) }
    func heading(_ level: Int) { eachLine { line, _ in level == 0 && Self.headed(line) == 0 ? line : (level == 0 ? "" : String(repeating: "#", count: level) + " ") + Self.bare(line) } }
    private static func headed(_ line: String) -> Int { line.firstMatch(of: #/^(#{1,6})\s/#).map { $0.1.count } ?? 0 }

    enum List { case bullets, numbers, tasks, quote }
    func list(_ kind: List) {
        let on: Bool = switch kind {
        case .bullets: lineText.firstMatch(of: #/^\s*[-*•]\s+(?!\[[ xX]\])/#) != nil
        case .numbers: lineText.firstMatch(of: #/^\s*\d+[.)]\s/#) != nil
        case .tasks: lineText.firstMatch(of: #/^\s*[-*•]\s+\[[ xX]\]/#) != nil
        case .quote: lineText.hasPrefix(">")
        }
        eachLine { line, index in
            let indent = String(line.prefix { $0 == " " || $0 == "\t" })
            let bare = Self.bare(line)
            if on { return indent + bare }
            switch kind {
            case .bullets: return "\(indent)- \(bare)"
            case .numbers: return "\(indent)\(index + 1). \(bare)"
            case .tasks: return "\(indent)- [ ] \(bare)"
            case .quote: return "> \(bare)"
            }
        }
    }
    func indent(_ more: Bool) { eachLine { line, _ in more ? "  " + line : line.hasPrefix("  ") ? String(line.dropFirst(2)) : line } }

    private func eachLine(_ change: (String, Int) -> String) {
        let range = line, whole = text.substring(with: range), ends = whole.hasSuffix("\n")
        let lines = (ends ? String(whole.dropLast()) : whole).components(separatedBy: "\n")
        let next = lines.enumerated().map { change($1, $0) }.joined(separator: "\n") + (ends ? "\n" : "")
        let grew = (next as NSString).length - range.length
        replace(range, with: next, select: NSRange(location: lines.count > 1 ? range.location : max(range.location, selection.location + grew), length: lines.count > 1 ? (next as NSString).length - (ends ? 1 : 0) : 0))
    }

    /// Who could say the line the caret ends.
    var speakers: [StoryNames.Member] {
        guard let names, selection.length == 0, selection.location <= text.length else { return [] }
        let line = text.lineRange(for: NSRange(location: selection.location, length: 0)), ends = NSMaxRange(line) - (text.substring(with: line).hasSuffix("\n") ? 1 : 0)
        guard selection.location == ends else { return [] }
        return names.suggestions(for: text.substring(with: NSRange(location: line.location, length: selection.location - line.location)))
    }
    /// "Ma" becomes "Mara: ".
    func speak(_ name: String) {
        let line = text.lineRange(for: NSRange(location: selection.location, length: 0))
        replace(NSRange(location: line.location, length: selection.location - line.location), with: "\(name): ")
    }
    /// What's on screen beside the line being said, or the next line to say after it.
    func otherSide() {
        let here = lineText.trimmingCharacters(in: .newlines), end = line.location + (here as NSString).length
        replace(NSRange(location: end, length: 0), with: "\n\n" + (here.hasPrefix(">") ? "" : "> "), select: NSRange(location: end + (here.hasPrefix(">") ? 2 : 4), length: 0))
    }

    func link(_ address: String) {
        let label = selectedText.nonEmpty ?? address
        replace(selection, with: "[\(label)](\(address.contains("://") || address.hasPrefix("mailto:") ? address : "https://" + address))")
    }
    /// A picture, video, table or line on lines of its own.
    func block(_ markdown: String) {
        let end = NSMaxRange(line), ends = end > 0 && text.substring(with: NSRange(location: end - 1, length: 1)) == "\n"
        let bare = lineText.nonEmpty == nil
        replace(bare ? line : NSRange(location: end, length: 0), with: (bare ? "" : ends ? "\n" : "\n\n") + markdown + "\n\n")
    }
}

/// Markdown shown the way it reads, without changing a character of it.
enum NoteStyle {
    private static func font(_ size: CGFloat, _ weight: Brand.Weight, _ style: UIFont.TextStyle = .body) -> UIFont { Brand.uiFont(size, weight, style) }
    private static func rule(_ pattern: String, _ options: NSRegularExpression.Options = [.anchorsMatchLines]) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: options) }
    private static let heading = rule(#"^(#{1,3}\s)(.*)$"#), quote = rule(#"^(>\s?)(.*)$"#), item = rule(#"^(\s*)([-*•]|\d{1,4}[.)])(\s+)(\[[ xX]\])?(.*)$"#)
    private static let fence = rule(#"^```[^\n]*\n[\s\S]*?(?:^```[^\n]*$|\z)"#), media = rule(#"^!\[[^\]]*\]\(library:[^)]*\)(?:\{[^}]*\})?\s*$"#), line = rule(#"^-{3,}\s*$"#)
    private static let pairs: [(NSRegularExpression, Int, (NSMutableAttributedString, NSRange) -> Void)] = [
        (rule(#"(\*\*)(?=\S)(.+?)(?<=\S)(\*\*)"#), 2, { text, range in font(text, range, .bold) }),
        (rule(#"(?<![*\w])(\*)(?![*\s])([^*\n]+?)(\*)(?!\*)"#), 2, { text, range in text.addAttribute(.obliqueness, value: 0.18, range: range) }),
        (rule(#"(~~)(.+?)(~~)"#), 2, { text, range in text.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range) }),
        (rule(#"(==)(.+?)(==)"#), 2, { text, range in text.addAttribute(.backgroundColor, value: UIColor.systemYellow.withAlphaComponent(0.35), range: range) }),
        (rule(#"(`)([^`\n]+)(`)"#), 2, { text, range in text.addAttributes([.font: UIFont.monospacedSystemFont(ofSize: 15, weight: .regular), .backgroundColor: UIColor.label.withAlphaComponent(0.07)], range: range) }),
        (rule(#"(\{\+s[a-z0-9]{8}:)([\s\S]+?)(\+\})"#), 2, { text, range in text.addAttributes([.foregroundColor: UIColor.systemGreen, .underlineStyle: NSUnderlineStyle.single.rawValue], range: range) }),
        (rule(#"(\{-s[a-z0-9]{8}:)([\s\S]+?)(-\})"#), 2, { text, range in text.addAttributes([.foregroundColor: UIColor.systemRed, .strikethroughStyle: NSUnderlineStyle.single.rawValue], range: range) }),
        (rule(#"(\[)([^\[\]\n]+)(\]\([^)\s]+\))"#), 2, { text, range in text.addAttribute(.foregroundColor, value: UIColor(Color.clusterAccent), range: range) }),
    ]
    private static let styled = rule(#"(\[)([^\[\]\n]+)(\]\{([a-zA-Z0-9#\- ]+)\})"#)

    /// Same size, heavier, so bold inside a heading stays big.
    private static func font(_ text: NSMutableAttributedString, _ range: NSRange, _ weight: Brand.Weight) {
        text.enumerateAttribute(.font, in: range) { value, part, _ in
            guard let old = value as? UIFont else { return }
            // Headings are Comfortaa; body text is the system font.
            let heavier = old.fontName.hasPrefix("Comfortaa") ? UIFont(name: weight.fontName, size: old.pointSize) : UIFont.systemFont(ofSize: old.pointSize, weight: .bold)
            text.addAttribute(.font, value: heavier ?? .boldSystemFont(ofSize: old.pointSize), range: part)
        }
    }

    @MainActor static func apply(to view: UITextView, names: StoryNames? = nil) {
        let storage = view.textStorage, source = storage.string as NSString
        // A very long note only restyles around the caret while typing.
        var range = NSRange(location: 0, length: source.length)
        if source.length > 40_000, view.isFirstResponder { range = source.paragraphRange(for: NSRange(location: max(0, view.selectedRange.location - 1), length: 0)) }
        let base: [NSAttributedString.Key: Any] = [.font: UIFont.preferredFont(forTextStyle: .callout), .foregroundColor: UIColor.label, .paragraphStyle: spacing(4)]
        let faint = UIColor.tertiaryLabel
        storage.beginEditing()
        storage.setAttributes(base, range: range)
        func each(_ rule: NSRegularExpression, _ run: (NSTextCheckingResult) -> Void) { for match in rule.matches(in: source as String, range: range) { run(match) } }
        each(heading) { match in
            let level = match.range(at: 1).length - 1
            storage.addAttributes([.font: level == 1 ? font(24, .bold, .title2) : level == 2 ? font(20, .bold, .title3) : font(17, .bold, .headline), .paragraphStyle: spacing(6, before: 8)], range: match.range)
            storage.addAttribute(.foregroundColor, value: faint, range: match.range(at: 1))
        }
        each(quote) { match in
            storage.addAttributes([.foregroundColor: UIColor.secondaryLabel, .paragraphStyle: spacing(4, indent: 16)], range: match.range)
            storage.addAttribute(.foregroundColor, value: UIColor(Color.clusterAccent), range: match.range(at: 1))
        }
        each(item) { match in
            let lead = CGFloat(match.range(at: 1).length) * 5 + 20
            storage.addAttribute(.paragraphStyle, value: spacing(3, hanging: lead), range: match.range)
            storage.addAttribute(.foregroundColor, value: UIColor(Color.clusterAccent), range: match.range(at: 2))
            let box = match.range(at: 4)
            guard box.location != NSNotFound else { return }
            storage.addAttributes([.foregroundColor: UIColor(Color.clusterAccent), .font: UIFont.monospacedSystemFont(ofSize: 15, weight: .semibold)], range: box)
            if source.substring(with: box).lowercased() == "[x]" { storage.addAttributes([.foregroundColor: UIColor.secondaryLabel, .strikethroughStyle: NSUnderlineStyle.single.rawValue], range: match.range(at: 5)) }
        }
        for (rule, inner, style) in pairs {
            each(rule) { match in
                style(storage, match.range(at: inner))
                storage.addAttribute(.foregroundColor, value: faint, range: match.range(at: 1))
                storage.addAttributes([.foregroundColor: faint], range: match.range(at: 3))
            }
        }
        each(styled) { match in
            for token in source.substring(with: match.range(at: 4)).split(separator: " ").map(String.init) {
                if token.hasPrefix("hl-") { let name = String(token.dropFirst(3)); storage.addAttribute(.backgroundColor, value: UIColor(NoteInline.colors[name] ?? Color(hex: name) ?? .yellow).withAlphaComponent(0.35), range: match.range(at: 2)) }
                else if let color = NoteInline.colors[token] ?? Color(hex: token) { storage.addAttribute(.foregroundColor, value: UIColor(color), range: match.range(at: 2)) }
            }
            storage.addAttribute(.foregroundColor, value: faint, range: match.range(at: 1))
            storage.addAttribute(.foregroundColor, value: faint, range: match.range(at: 3))
        }
        if let names {
            if let mention = names.mention { each(mention) { match in if let member = names.member(source.substring(with: match.range)) { storage.addAttribute(.foregroundColor, value: UIColor(member.tint), range: match.range) } } }
            each(names.cue) { match in
                storage.addAttribute(.foregroundColor, value: UIColor(names.member(source.substring(with: match.range(at: 2)))?.tint ?? .clusterAccent), range: match.range)
                font(storage, match.range, .bold)
            }
        }
        each(media) { match in storage.addAttributes([.foregroundColor: UIColor(Color.clusterAccent), .font: UIFont.monospacedSystemFont(ofSize: 12, weight: .regular)], range: match.range) }
        each(line) { match in storage.addAttribute(.foregroundColor, value: faint, range: match.range) }
        each(fence) { match in storage.setAttributes([.font: UIFont.monospacedSystemFont(ofSize: 14, weight: .regular), .foregroundColor: UIColor.label, .backgroundColor: UIColor.label.withAlphaComponent(0.05)], range: match.range) }
        storage.endEditing()
        view.typingAttributes = base
    }

    private static func spacing(_ after: CGFloat, before: CGFloat = 0, indent: CGFloat = 0, hanging: CGFloat = 0) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 3
        style.paragraphSpacing = after
        style.paragraphSpacingBefore = before
        style.firstLineHeadIndent = indent
        style.headIndent = max(indent, hanging)
        return style
    }
}
