import JavaScriptCore
import SwiftUI

struct GridRect: Hashable {
    var r1: Int, c1: Int, r2: Int, c2: Int

    var rows: Int { r2 - r1 + 1 }
    var cols: Int { c2 - c1 + 1 }
    var single: Bool { r1 == r2 && c1 == c2 }
    var engine: [String: Int] { ["r1": r1, "c1": c1, "r2": r2, "c2": c2] }
    func contains(_ row: Int, _ col: Int) -> Bool { row >= r1 && row <= r2 && col >= c1 && col <= c2 }
}

struct GridPoint: Hashable { var row: Int, col: Int }

struct GridStyle: Decodable, Equatable {
    var b: Bool?, i: Bool?, u: Bool?, s: Bool?, wrap: Bool?
    var h: String?, v: String?, color: String?, fill: String?, fmt: String?, bd: String?
    var dp: Int?
    var size: Double?
}

struct GridCellView: Decodable {
    let row: Int, col: Int
    let text: String
    let align: String
    let error: Bool
    let style: GridStyle?
}

struct GridCellDetail: Decodable { let raw: String; let text: String; let style: GridStyle?; let format: String; let error: Bool }

struct GridSummary: Decodable { let label: String; let filled: Int; let numbers: Int; let sum: Double; let average: Double; let min: Double; let max: Double }

struct GridState: Decodable {
    struct Sheet: Decodable, Identifiable, Equatable {
        let id: String
        let name: String
        let rows: Int, cols: Int
        let color: String?
        let frozenRows: Int, frozenCols: Int
        let colWidths: [String: Double], rowHeights: [String: Double]
    }
    let title: String
    let canUndo: Bool, canRedo: Bool, pending: Bool, missing: Bool
    let seq: Int
    let epoch: String
    let colWidth: Double, rowHeight: Double
    let sheets: [Sheet]
}

struct GridFunction: Decodable, Identifiable { let name: String; let args: String; let about: String; var id: String { name } }

/// One open grid, edited live with everyone else who has it open. What a change does to
/// it is worked out by the engine; this keeps the selection and talks to the server.
@MainActor @Observable
final class GridModel {
    enum Status: Equatable { case loading, live, sending, offline, readOnly, failed(String) }

    let id: String
    private let client: ClusterAPI
    private let grid: JSValue?
    private let clientId = "ios-" + UUID().uuidString.lowercased()

    private(set) var state: GridState?
    private(set) var status = Status.loading
    /// Goes up with every change, for the drawing.
    private(set) var version = 0
    var notice: String?
    private(set) var sheetId = ""
    private(set) var anchor = GridPoint(row: 0, col: 0)
    private(set) var focus = GridPoint(row: 0, col: 0)
    /// What's being typed into the anchor cell; nil when nothing is.
    var typing: String?
    /// Someone is looking at this spot: scroll there.
    private(set) var reveal = 0
    private var sending = false

    init(id: String, client: ClusterAPI) {
        self.id = id
        self.client = client
        grid = Engine.call("grid")
    }

    /// A grid to look at, like the one in a packet.
    init(reading document: [String: Any], title: String, client: ClusterAPI) {
        id = ""
        self.client = client
        grid = Engine.call("grid")
        let snapshot: [String: Any] = ["doc": document, "title": title, "seq": 0, "epoch": ""]
        if let data = try? JSONSerialization.data(withJSONObject: snapshot) { _ = grid?.invokeMethod("load", withArguments: [String(decoding: data, as: UTF8.self)]) }
        refresh()
        status = .readOnly
    }

    private var path: String { "/api/library/\(id)/grid" }
    var sheet: GridState.Sheet? { state?.sheets.first { $0.id == sheetId } ?? state?.sheets.first }
    var canEdit: Bool { state != nil && status != .readOnly }
    var selection: GridRect { GridRect(r1: min(anchor.row, focus.row), c1: min(anchor.col, focus.col), r2: max(anchor.row, focus.row), c2: max(anchor.col, focus.col)) }

    // MARK: Reading

    func cells(_ rect: GridRect) -> [GridCellView] {
        Engine.decode(grid?.invokeMethod("cells", withArguments: [sheetId, rect.r1, rect.c1, rect.r2, rect.c2])) ?? []
    }
    var active: GridCellDetail? {
        _ = version
        return Engine.decode(grid?.invokeMethod("cell", withArguments: [sheetId, anchor.row, anchor.col]))
    }
    var summary: GridSummary? {
        _ = version
        return Engine.decode(grid?.invokeMethod("summary", withArguments: [sheetId, selection.engine]))
    }

    // MARK: Selecting

    func select(_ point: GridPoint, to other: GridPoint? = nil, show: Bool = false) {
        guard let sheet else { return }
        let clamp = { (point: GridPoint) in GridPoint(row: max(0, min(sheet.rows - 1, point.row)), col: max(0, min(sheet.cols - 1, point.col))) }
        anchor = clamp(point)
        focus = clamp(other ?? point)
        if show { reveal += 1 }
    }
    func extend(to point: GridPoint) { select(anchor, to: point) }
    func extend(from point: GridPoint, to other: GridPoint) { select(point, to: other) }
    func selectRow(_ row: Int) { select(GridPoint(row: row, col: 0), to: GridPoint(row: row, col: (sheet?.cols ?? 1) - 1)) }
    func selectColumn(_ col: Int) { select(GridPoint(row: 0, col: col), to: GridPoint(row: (sheet?.rows ?? 1) - 1, col: col)) }
    func selectAll() { guard let sheet else { return }; select(GridPoint(row: 0, col: 0), to: GridPoint(row: sheet.rows - 1, col: sheet.cols - 1)) }
    func open(sheet id: String) { finishTyping(); sheetId = id; select(GridPoint(row: 0, col: 0), show: true); version += 1 }

    // MARK: Typing

    func startTyping(_ text: String? = nil) {
        guard canEdit else { return }
        select(anchor, show: true)
        typing = text ?? active?.raw ?? ""
    }
    /// Stores what was typed, then moves on.
    func finishTyping(down: Int = 0, right: Int = 0) {
        if let text = typing {
            typing = nil
            if text != active?.raw { edit("type", sheetId, anchor.row, anchor.col, text) }
        }
        if down != 0 || right != 0 { select(GridPoint(row: anchor.row + down, col: anchor.col + right), show: true) }
    }
    /// A tap on a cell while a formula is being typed puts its address in.
    func point(at cell: GridPoint) -> Bool {
        guard let text = typing, text.hasPrefix("="), let last = text.last, "=(,+-*/^&<>: ".contains(last) else { return false }
        typing = text + GridAddress.name(cell)
        return true
    }

    // MARK: Editing

    /// Runs one of the engine's edits and sends it. True when it changed something.
    @discardableResult
    private func edit(_ name: String, _ arguments: Any...) -> Bool {
        guard canEdit else { return false }
        let changed = grid?.invokeMethod(name, withArguments: arguments)
        refresh()
        Task { await flush() }
        return changed?.isString == true ? changed?.toString().isEmpty == false : changed?.toBool() == true
    }

    func style(_ patch: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: patch) else { return }
        edit("style", sheetId, selection.engine, String(decoding: data, as: UTF8.self))
    }
    func clear(_ what: String = "values") { edit("clear", sheetId, selection.engine, what) }
    func copy(cut: Bool = false) {
        finishTyping()
        UIPasteboard.general.string = grid?.invokeMethod("copy", withArguments: [sheetId, selection.engine, cut])?.toString()
    }
    func paste() {
        guard let text = UIPasteboard.general.string, !text.isEmpty else { return }
        edit("paste", sheetId, selection.engine, text)
    }
    func sort(descending: Bool) { if !edit("sort", sheetId, selection.engine, anchor.col, descending) { notice = "There's nothing to sort here" } }
    func fill(to rect: GridRect) { edit("fill", sheetId, selection.engine, rect.engine); select(GridPoint(row: rect.r1, col: rect.c1), to: GridPoint(row: rect.r2, col: rect.c2)) }
    func fillDown() { edit("fill", sheetId, GridRect(r1: selection.r1, c1: selection.c1, r2: selection.r1, c2: selection.c2).engine, selection.engine) }
    func insert(_ axis: String, after: Bool) {
        let rows = axis == "row", count = min(rows ? selection.rows : selection.cols, rows ? 1000 : 100)
        edit("insert", sheetId, axis, rows ? (after ? selection.r2 + 1 : selection.r1) : (after ? selection.c2 + 1 : selection.c1), count)
    }
    func delete(_ axis: String) {
        let rows = axis == "row", at = rows ? selection.r1 : selection.c1
        if edit("remove", sheetId, axis, at, rows ? selection.rows : selection.cols) { select(GridPoint(row: rows ? at : anchor.row, col: rows ? anchor.col : at)) }
        else { notice = "A sheet keeps at least one \(rows ? "row" : "column")" }
    }
    func resize(_ axis: String, _ index: Int, _ size: Double) { edit("size", sheetId, axis, index, max(24, min(1200, size.rounded()))) }
    func freeze(rows: Int, cols: Int) { edit("freeze", sheetId, rows, cols) }
    /// The total of what's above or beside, or an open formula to finish.
    func total(_ name: String = "SUM") {
        finishTyping()
        let formula = grid?.invokeMethod("total", withArguments: [sheetId, anchor.row, anchor.col, name])?.toString() ?? ""
        startTyping(formula.isEmpty ? "=\(name)(" : formula)
    }
    func addSheet(copying source: String? = nil) {
        guard canEdit, let made = grid?.invokeMethod("addSheet", withArguments: [source ?? NSNull() as Any])?.toString(), !made.isEmpty else { return }
        refresh()
        open(sheet: made)
        Task { await flush() }
    }
    func rename(sheet id: String, _ name: String) { edit("renameSheet", id, name) }
    func delete(sheet id: String) {
        let next = state?.sheets.first { $0.id != id }?.id
        if edit("deleteSheet", id), id == sheetId, let next { open(sheet: next) }
    }
    func rename(_ title: String) {
        guard canEdit, title != state?.title else { return }
        _ = grid?.invokeMethod("rename", withArguments: [title.nonEmpty ?? "Untitled grid"])
        refresh()
        Task { await flush() }
    }
    func undo() { edit("step", "undo") }
    func redo() { edit("step", "redo") }

    private func refresh() {
        state = Engine.decode(grid?.invokeMethod("state", withArguments: []))
        if let state, !state.sheets.contains(where: { $0.id == sheetId }) { sheetId = state.sheets.first?.id ?? ""; typing = nil }
        if let sheet, selection.r2 >= sheet.rows || selection.c2 >= sheet.cols { select(anchor, to: focus) }
        version += 1
    }

    // MARK: Live

    /// Keeps the grid current for as long as it's open.
    func run() async {
        guard !id.isEmpty else { return }
        do { try await load(kept: true) } catch {
            status = .failed((error as? APIError).map { [403, 404].contains($0.status) ? "This grid isn't here anymore, or it isn't shared with you." : $0.localizedDescription } ?? error.localizedDescription)
            return
        }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(2.5))
            if Task.isCancelled { break }
            if state?.pending == true { await flush() } else { await catchUp() }
        }
    }

    private func load(kept: Bool = false) async throws {
        let snapshot = try await client.text("GET", path, kept: kept)
        _ = grid?.invokeMethod("load", withArguments: [snapshot])
        refresh()
        if status == .loading || status == .offline { status = .live }
    }

    private func catchUp() async {
        guard let state, !sending else { return }
        do {
            let reply = try await client.text("GET", "\(path)/ops?since=\(state.seq)&epoch=\(state.epoch.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")")
            if grid?.invokeMethod("absorb", withArguments: [reply, clientId])?.toBool() == true { refresh() }
            if status == .offline { status = .live }
        } catch let failure as APIError where failure.status == 409 {
            try? await load()
        } catch let failure as APIError where failure.status == 0 {
            if status != .readOnly { status = .offline }
        } catch {}
    }

    /// Sends what's waiting, one edit at a time. An edit that fails on the way goes again as it was.
    func flush() async {
        guard !sending, status != .readOnly else { return }
        sending = true
        defer { sending = false }
        while let body = grid?.invokeMethod("next", withArguments: [clientId])?.toString(), !body.isEmpty {
            status = .sending
            do {
                let reply = try await client.text("POST", path, body)
                _ = grid?.invokeMethod("accept", withArguments: [reply])
                status = .live
                refresh()
            } catch let failure as APIError where failure.status == 409 {
                _ = grid?.invokeMethod("giveBack", withArguments: [])
                guard (try? await load()) != nil else { status = .offline; return }
            } catch let failure as APIError where failure.status == 403 {
                _ = grid?.invokeMethod("discard", withArguments: [true])
                status = .readOnly
                try? await load()
                return
            } catch let failure as APIError where failure.status != 0 && failure.status < 500 {
                _ = grid?.invokeMethod("discard", withArguments: [false])
                notice = failure.localizedDescription
                status = .live
                try? await load()
                return
            } catch {
                status = .offline
                return
            }
        }
    }
}

enum GridAddress {
    static func column(_ col: Int) -> String {
        var name = "", value = col + 1
        while value > 0 { value -= 1; name = String(UnicodeScalar(UInt8(65 + value % 26))) + name; value /= 26 }
        return name
    }
    static func name(_ point: GridPoint) -> String { "\(column(point.col))\(point.row + 1)" }
}
