import Foundation

/// The server's plain-text operations for live notes, counted in UTF-16 units
/// like JavaScript strings: a positive number keeps that many units, a negative
/// one deletes, a string inserts.
enum TextOT {
    enum Part: Equatable {
        case keep(Int), delete(Int), insert([UInt16])
        var json: Any {
            switch self {
            case let .keep(n): n
            case let .delete(n): -n
            case let .insert(units): String(utf16CodeUnits: units, count: units.count)
            }
        }
    }
    typealias Op = [Part]

    static func json(_ op: Op) -> [Any] { op.map(\.json) }

    private static func push(_ op: inout Op, _ part: Part) {
        switch (part, op.last) {
        case let (.keep(n), _) where n == 0, let (.delete(n), _) where n == 0: return
        case let (.insert(u), _) where u.isEmpty: return
        case let (.keep(n), .keep(m)?): op[op.count - 1] = .keep(m + n)
        case let (.delete(n), .delete(m)?): op[op.count - 1] = .delete(m + n)
        case let (.insert(u), .insert(v)?): op[op.count - 1] = .insert(v + u)
        case let (.insert(u), .delete?):
            // Inserts sit before deletes at the same spot.
            if op.count > 1, case let .insert(v) = op[op.count - 2] { op[op.count - 2] = .insert(v + u) }
            else { op.insert(.insert(u), at: op.count - 1) }
        default: op.append(part)
        }
    }

    /// One changed span from `before` to `after`.
    static func diff(_ before: String, _ after: String) -> Op {
        let a = Array(before.utf16), b = Array(after.utf16)
        var start = 0
        while start < min(a.count, b.count), a[start] == b[start] { start += 1 }
        var endA = a.count, endB = b.count
        while endA > start, endB > start, a[endA - 1] == b[endB - 1] { endA -= 1; endB -= 1 }
        var op: Op = []
        push(&op, .keep(start))
        push(&op, .insert(Array(b[start..<endB])))
        push(&op, .delete(endA - start))
        push(&op, .keep(a.count - endA))
        return op
    }

    static func apply(_ text: String, _ op: Op) -> String? {
        let units = Array(text.utf16)
        var index = 0
        var out: [UInt16] = []
        for part in op {
            switch part {
            case let .keep(n):
                guard index + n <= units.count else { return nil }
                out += units[index..<index + n]; index += n
            case let .delete(n): index += n
            case let .insert(u): out += u
            }
        }
        guard index == units.count else { return nil }
        return String(utf16CodeUnits: out, count: out.count)
    }

    /// `a` and `b` were made against the same text; returns `a` rewritten to
    /// apply after `b`. Ties put `a`'s insert first, as the server does.
    static func transform(_ a: Op, over b: Op) -> Op? {
        var out: Op = []
        var i = 0, j = 0
        var x = a.first, y = b.first
        func nextX() { i += 1; x = i < a.count ? a[i] : nil }
        func nextY() { j += 1; y = j < b.count ? b[j] : nil }
        while x != nil || y != nil {
            if case let .insert(u)? = x { push(&out, .insert(u)); nextX(); continue }
            if case let .insert(u)? = y { push(&out, .keep(u.count)); nextY(); continue }
            guard let left = x, let right = y else { return nil }
            switch (left, right) {
            case let (.keep(p), .keep(q)):
                let n = min(p, q); push(&out, .keep(n))
                if p > n { x = .keep(p - n) } else { nextX() }
                if q > n { y = .keep(q - n) } else { nextY() }
            case let (.delete(p), .delete(q)):
                let n = min(p, q)
                if p > n { x = .delete(p - n) } else { nextX() }
                if q > n { y = .delete(q - n) } else { nextY() }
            case let (.delete(p), .keep(q)):
                let n = min(p, q); push(&out, .delete(n))
                if p > n { x = .delete(p - n) } else { nextX() }
                if q > n { y = .keep(q - n) } else { nextY() }
            case let (.keep(p), .delete(q)):
                let n = min(p, q)
                if p > n { x = .keep(p - n) } else { nextX() }
                if q > n { y = .delete(q - n) } else { nextY() }
            default: return nil
            }
        }
        return out
    }

    /// Edits made here since `base`, carried onto `server` (which also moved on
    /// from `base`). Falls back to the server's text if they can't be combined.
    static func merge(base: String, local: String, server: String) -> String {
        guard local != base else { return server }
        guard server != base else { return local }
        guard let mine = transform(diff(base, local), over: diff(base, server)), let merged = apply(server, mine) else { return server }
        return merged
    }
}
