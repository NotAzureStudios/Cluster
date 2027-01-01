import SwiftUI
import UIKit

/// The cells themselves: scrolls, zooms, and draws only what's on screen.
struct GridSurface: UIViewRepresentable {
    let model: GridModel
    // Read in the parent's body, so a change there redraws here.
    let version: Int
    let selection: GridRect
    let anchor: GridPoint
    let reveal: Int
    let typing: Bool

    func makeUIView(context: Context) -> GridScrollView { GridScrollView(model: model) }
    func updateUIView(_ view: GridScrollView, context: Context) { view.update(version: version, reveal: reveal) }
}

final class GridScrollView: UIScrollView, UIScrollViewDelegate, UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
    private let model: GridModel
    private let canvas = GridCanvas()
    private var version = -1
    private var reveal = 0
    private var height: CGFloat = 0
    fileprivate var columns: [CGFloat] = [0], rows: [CGFloat] = [0]
    fileprivate var magnification: CGFloat = 1
    private var pinchStart: CGFloat = 1
    private lazy var drag = UIPanGestureRecognizer(target: self, action: #selector(dragged))
    private lazy var menu = UIEditMenuInteraction(delegate: self)
    private enum Drag { case topLeft, bottomRight, fill, column(Int, CGFloat) }
    private var holding: Drag?
    private var waiting: DispatchWorkItem?
    fileprivate var fillTarget: GridRect?
    fileprivate var resizing: (col: Int, width: CGFloat)?

    static let headWidth: CGFloat = 42, headHeight: CGFloat = 26

    init(model: GridModel) {
        self.model = model
        super.init(frame: .zero)
        canvas.owner = self
        canvas.model = model
        canvas.isOpaque = true
        canvas.contentMode = .redraw
        canvas.isUserInteractionEnabled = false
        addSubview(canvas)
        delegate = self
        alwaysBounceVertical = true
        alwaysBounceHorizontal = true
        contentInsetAdjustmentBehavior = .never
        keyboardDismissMode = .none
        isDirectionalLockEnabled = true
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
        let double = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
        double.numberOfTapsRequired = 2
        addGestureRecognizer(double)
        addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(pressed)))
        addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched)))
        drag.delegate = self
        drag.maximumNumberOfTouches = 1
        addGestureRecognizer(drag)
        panGestureRecognizer.require(toFail: drag)
        addInteraction(menu)
        isAccessibilityElement = false
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: GridScrollView, _: UITraitCollection) in view.canvas.setNeedsDisplay() }
    }
    required init?(coder: NSCoder) { nil }

    func update(version: Int, reveal: Int) {
        if version != self.version { self.version = version; measure(); canvas.forget() }
        if reveal != self.reveal { self.reveal = reveal; show(model.anchor) }
        canvas.setNeedsDisplay()
    }

    private func measure() {
        guard let state = model.state, let sheet = model.sheet else { return }
        func edges(_ count: Int, _ sizes: [String: Double], _ size: Double) -> [CGFloat] {
            var list = [CGFloat](repeating: 0, count: count + 1)
            for index in 0..<count { list[index + 1] = list[index] + CGFloat(sizes.isEmpty ? size : sizes[String(index)] ?? size) * magnification }
            return list
        }
        columns = edges(sheet.cols, sheet.colWidths, state.colWidth)
        rows = edges(sheet.rows, sheet.rowHeights, state.rowHeight + 6)
        contentSize = CGSize(width: Self.headWidth + columns.last! + 60, height: Self.headHeight + rows.last! + 40)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // The keyboard came up: keep what's being typed into in view.
        if bounds.height < height - 40, model.typing != nil { height = bounds.height; show(model.anchor) }
        height = bounds.height
        let frame = CGRect(origin: contentOffset, size: bounds.size)
        if canvas.frame != frame { canvas.frame = frame; canvas.setNeedsDisplay() }
    }
    func scrollViewDidScroll(_ scrollView: UIScrollView) { setNeedsLayout() }

    // MARK: Places

    fileprivate var frozen: CGSize {
        guard let sheet = model.sheet else { return .zero }
        return CGSize(width: columns[min(sheet.frozenCols, columns.count - 1)], height: rows[min(sheet.frozenRows, rows.count - 1)])
    }
    /// The last edge at or before a distance.
    fileprivate static func index(_ edges: [CGFloat], _ distance: CGFloat) -> Int {
        var low = 0, high = edges.count - 2
        while low < high { let middle = (low + high + 1) / 2; if edges[middle] <= distance { low = middle } else { high = middle - 1 } }
        return max(0, low)
    }
    private enum Hit { case cell(GridPoint), row(Int), column(Int), corner }
    /// What's under a point of the visible area.
    private func hit(_ point: CGPoint) -> Hit {
        let x = point.x - Self.headWidth, y = point.y - Self.headHeight
        let col = Self.index(columns, x < frozen.width ? max(0, x) : x + contentOffset.x), row = Self.index(rows, y < frozen.height ? max(0, y) : y + contentOffset.y)
        if x < 0 && y < 0 { return .corner }
        if y < 0 { return .column(col) }
        if x < 0 { return .row(row) }
        return .cell(GridPoint(row: row, col: col))
    }
    private func at(_ gesture: UIGestureRecognizer) -> CGPoint { gesture.location(in: canvas) }

    /// Where a stretch of cells shows, in the visible area.
    fileprivate func place(_ rect: GridRect) -> CGRect {
        guard let sheet = model.sheet, rect.r2 + 1 < rows.count, rect.c2 + 1 < columns.count else { return .null }
        let dx = rect.c1 < sheet.frozenCols ? 0 : contentOffset.x, dy = rect.r1 < sheet.frozenRows ? 0 : contentOffset.y
        return CGRect(x: Self.headWidth + columns[rect.c1] - dx, y: Self.headHeight + rows[rect.r1] - dy, width: columns[rect.c2 + 1] - columns[rect.c1], height: rows[rect.r2 + 1] - rows[rect.r1])
    }

    private func show(_ point: GridPoint) {
        let cell = place(GridRect(r1: point.row, c1: point.col, r2: point.row, c2: point.col))
        guard !cell.isNull, let sheet = model.sheet else { return }
        var offset = contentOffset
        let left = Self.headWidth + frozen.width, top = Self.headHeight + frozen.height
        if point.col >= sheet.frozenCols { if cell.minX < left { offset.x += cell.minX - left } else if cell.maxX > bounds.width { offset.x += min(cell.maxX - bounds.width, cell.minX - left) } }
        if point.row >= sheet.frozenRows { if cell.minY < top { offset.y += cell.minY - top } else if cell.maxY > bounds.height { offset.y += min(cell.maxY - bounds.height, cell.minY - top) } }
        if offset != contentOffset { setContentOffset(CGPoint(x: max(0, offset.x), y: max(0, offset.y)), animated: false) }
    }

    // MARK: Gestures

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        menu.dismissMenu()
        switch hit(at(gesture)) {
        case .corner: model.finishTyping(); model.selectAll()
        case .row(let row): model.finishTyping(); model.selectRow(row)
        case .column(let col): model.finishTyping(); model.selectColumn(col)
        case .cell(let point):
            if model.point(at: point) { return }
            let again = model.typing == nil && model.selection.single && model.anchor == point
            model.finishTyping()
            guard again else { model.select(point); break }
            // A second tap may still follow, to start typing.
            let place = at(gesture), show = DispatchWorkItem { [weak self] in self?.showMenu(at: place) }
            waiting = show
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: show)
        }
        UISelectionFeedbackGenerator().selectionChanged()
    }
    @objc private func doubleTapped(_ gesture: UITapGestureRecognizer) {
        guard case .cell(let point) = hit(at(gesture)) else { return }
        waiting?.cancel()
        menu.dismissMenu()
        model.select(point)
        model.startTyping()
    }
    @objc private func pressed(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began else { return }
        switch hit(at(gesture)) {
        case .cell(let point): if !model.selection.contains(point.row, point.col) { model.select(point) }
        case .row(let row): if !model.selection.contains(row, 0) { model.selectRow(row) }
        case .column(let col): if !model.selection.contains(0, col) { model.selectColumn(col) }
        case .corner: model.selectAll()
        }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        showMenu(at: at(gesture))
    }
    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        if gesture.state == .began { pinchStart = magnification }
        let next = min(2.5, max(0.5, pinchStart * gesture.scale)), ratio = next / magnification
        guard abs(ratio - 1) > 0.002 else { return }
        // What's under the fingers stays there.
        let point = at(gesture), offset = contentOffset
        magnification = next
        measure()
        contentOffset = CGPoint(x: max(0, (offset.x + point.x - Self.headWidth) * ratio - point.x + Self.headWidth), y: max(0, (offset.y + point.y - Self.headHeight) * ratio - point.y + Self.headHeight))
        canvas.setNeedsDisplay()
    }

    /// Only the handles of the selection, and the edge of a selected column's header, start a drag; anything else scrolls.
    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === drag else { return super.gestureRecognizerShouldBegin(gesture) }
        let move = drag.translation(in: canvas), end = at(drag), point = CGPoint(x: end.x - move.x, y: end.y - move.y)
        holding = nil
        guard model.typing == nil else { return false }
        let box = place(model.selection)
        func near(_ x: CGFloat, _ y: CGFloat) -> Bool { abs(point.x - x) < 24 && abs(point.y - y) < 24 }
        if point.y < Self.headHeight + 4, model.canEdit, case .column(let col) = hit(CGPoint(x: max(Self.headWidth, point.x - 14), y: 1)), abs(place(GridRect(r1: 0, c1: col, r2: 0, c2: col)).maxX - point.x) < 16 {
            holding = .column(col, columns[col + 1] - columns[col])
        } else if near(box.maxX, box.maxY) { holding = .bottomRight }
        else if near(box.minX, box.minY) { holding = .topLeft }
        else if model.canEdit, near(box.midX, box.maxY) { holding = .fill }
        return holding != nil
    }

    @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
        guard let held = holding else { return }
        let box = model.selection, ended = gesture.state == .ended
        if gesture.state == .cancelled || gesture.state == .failed { fillTarget = nil; resizing = nil; self.holding = nil; canvas.setNeedsDisplay(); return }
        if case .column(let col, let width) = held {
            let next = max(24, width + gesture.translation(in: canvas).x)
            resizing = ended ? nil : (col, next)
            if ended { model.resize("col", col, Double(next / magnification)) }
            canvas.setNeedsDisplay()
        } else if case .cell(let point) = hit(CGPoint(x: max(Self.headWidth, at(gesture).x), y: max(Self.headHeight, at(gesture).y))) {
            switch held {
            case .bottomRight: model.extend(from: GridPoint(row: min(box.r1, point.row), col: min(box.c1, point.col)), to: point)
            case .topLeft: model.extend(from: GridPoint(row: min(box.r2, point.row), col: min(box.c2, point.col)), to: GridPoint(row: box.r2, col: box.c2))
            case .fill:
                fillTarget = point.row > box.r2 ? GridRect(r1: box.r1, c1: box.c1, r2: point.row, c2: box.c2) : nil
                if ended, let target = fillTarget { fillTarget = nil; model.fill(to: target) }
                canvas.setNeedsDisplay()
            case .column: break
            }
            scrollWhileDragging(at(gesture))
        }
        if ended { self.holding = nil }
    }
    private func scrollWhileDragging(_ point: CGPoint) {
        var offset = contentOffset
        if point.x > bounds.width - 30 { offset.x += 12 } else if point.x < Self.headWidth + frozen.width + 16 { offset.x -= 12 }
        if point.y > bounds.height - 30 { offset.y += 12 } else if point.y < Self.headHeight + frozen.height + 16 { offset.y -= 12 }
        contentOffset = CGPoint(x: max(0, min(contentSize.width - bounds.width, offset.x)), y: max(0, min(contentSize.height - bounds.height, offset.y)))
    }

    // MARK: Menu

    private func showMenu(at point: CGPoint) {
        menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: convert(point, from: canvas)))
    }
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        let model = self.model, box = model.selection, sheet = model.sheet
        let wholeRows = box.cols == sheet?.cols, wholeCols = box.rows == sheet?.rows
        var items: [UIMenuElement] = []
        func add(_ title: String, _ run: @escaping () -> Void) { items.append(UIAction(title: title) { _ in run() }) }
        if model.canEdit {
            if box.single { add("Edit") { model.startTyping() } }
            add("Cut") { model.copy(cut: true) }
        }
        add("Copy") { model.copy() }
        if model.canEdit {
            if UIPasteboard.general.hasStrings { add("Paste") { model.paste() } }
            add("Clear") { model.clear() }
            if box.rows > 1 && !wholeCols { add("Fill down") { model.fillDown() } }
            if !wholeCols { add("Insert row") { model.insert("row", after: false) }; add(box.rows > 1 ? "Delete rows" : "Delete row") { model.delete("row") } }
            if !wholeRows { add("Insert column") { model.insert("col", after: false) }; add(box.cols > 1 ? "Delete columns" : "Delete column") { model.delete("col") } }
        }
        return UIMenu(children: items)
    }

    // MARK: VoiceOver

    override var accessibilityElements: [Any]? {
        get {
            canvas.visible.prefix(300).map { cell in
                let element = UIAccessibilityElement(accessibilityContainer: self)
                element.accessibilityLabel = "\(GridAddress.name(GridPoint(row: cell.row, col: cell.col))), \(cell.text)"
                element.accessibilityTraits = .button
                element.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(place(GridRect(r1: cell.row, c1: cell.col, r2: cell.row, c2: cell.col)), in: canvas)
                return element
            }
        }
        set {}
    }
}

/// Draws the visible cells, headers and selection.
private final class GridCanvas: UIView {
    weak var owner: GridScrollView?
    weak var model: GridModel?
    private struct Stretch { let rect: GridRect; let cells: [GridPoint: GridCellView] }
    /// Cells already read, for the scrolling part and for each frozen part.
    private var read: [Int: Stretch] = [:]
    private(set) var visible: [GridCellView] = []

    func forget() { read = [:] }

    private func stretch(_ pane: Int, _ rect: GridRect, _ sheet: GridState.Sheet) -> [GridPoint: GridCellView] {
        if let known = read[pane], known.rect.r1 <= rect.r1, known.rect.r2 >= rect.r2, known.rect.c1 <= rect.c1, known.rect.c2 >= rect.c2 { return known.cells }
        // More than what shows, so a little scrolling needs nothing new.
        let wide = GridRect(r1: max(0, rect.r1 - 40), c1: max(0, rect.c1 - 8), r2: min(sheet.rows - 1, rect.r2 + 60), c2: min(sheet.cols - 1, rect.c2 + 10))
        let found = Dictionary((model?.cells(wide) ?? []).map { (GridPoint(row: $0.row, col: $0.col), $0) }, uniquingKeysWith: { $1 })
        read[pane] = Stretch(rect: wide, cells: found)
        return found
    }

    private var paper: UIColor { traitCollection.userInterfaceStyle == .dark ? UIColor(red: 0.082, green: 0.094, blue: 0.114, alpha: 1) : .white }
    private var head: UIColor { .secondarySystemBackground }
    private let accent = UIColor(red: 87 / 255, green: 193 / 255, blue: 1, alpha: 1)

    override func draw(_ dirty: CGRect) {
        guard let owner, let model, let sheet = model.sheet, let context = UIGraphicsGetCurrentContext() else { return }
        paper.setFill()
        context.fill(bounds)
        visible = []
        let offset = owner.contentOffset, frozen = owner.frozen, left = GridScrollView.headWidth, top = GridScrollView.headHeight
        let middle = CGRect(x: left + frozen.width, y: top + frozen.height, width: bounds.width - left - frozen.width, height: bounds.height - top - frozen.height)
        func range(_ edges: [CGFloat], _ from: CGFloat, _ length: CGFloat, _ first: Int) -> ClosedRange<Int>? {
            guard length > 0, first < edges.count - 1 else { return nil }
            let low = max(first, GridScrollView.index(edges, max(0, from))), high = GridScrollView.index(edges, max(0, from + length))
            return low <= high ? low...high : nil
        }
        let bodyCols = range(owner.columns, offset.x + frozen.width, middle.width, sheet.frozenCols), bodyRows = range(owner.rows, offset.y + frozen.height, middle.height, sheet.frozenRows)
        let fixedCols = sheet.frozenCols > 0 ? 0...(sheet.frozenCols - 1) : nil, fixedRows = sheet.frozenRows > 0 ? 0...(sheet.frozenRows - 1) : nil
        let panes: [(Int, ClosedRange<Int>?, ClosedRange<Int>?, CGRect, CGPoint)] = [
            (0, bodyRows, bodyCols, middle, offset),
            (1, fixedRows, bodyCols, CGRect(x: middle.minX, y: top, width: middle.width, height: frozen.height), CGPoint(x: offset.x, y: 0)),
            (2, bodyRows, fixedCols, CGRect(x: left, y: middle.minY, width: frozen.width, height: middle.height), CGPoint(x: 0, y: offset.y)),
            (3, fixedRows, fixedCols, CGRect(x: left, y: top, width: frozen.width, height: frozen.height), .zero),
        ]
        for (pane, rows, cols, clip, shift) in panes {
            guard let rows, let cols else { continue }
            context.saveGState()
            context.clip(to: clip)
            draw(pane, rows, cols, CGPoint(x: left - shift.x, y: top - shift.y), sheet, owner, context)
            context.restoreGState()
        }
        drawSelection(owner, model, context)
        drawHeads(owner, model, bodyRows, bodyCols, fixedRows, fixedCols, offset, frozen, context)
        UIColor.separator.setFill()
        if sheet.frozenCols > 0 { context.fill(CGRect(x: middle.minX - 1, y: 0, width: 1.5, height: bounds.height)) }
        if sheet.frozenRows > 0 { context.fill(CGRect(x: 0, y: middle.minY - 1, width: bounds.width, height: 1.5)) }
    }

    private func draw(_ pane: Int, _ rows: ClosedRange<Int>, _ cols: ClosedRange<Int>, _ origin: CGPoint, _ sheet: GridState.Sheet, _ owner: GridScrollView, _ context: CGContext) {
        // Text from a cell off the left edge can run into view.
        let rect = GridRect(r1: rows.lowerBound, c1: pane == 0 || pane == 1 ? max(sheet.frozenCols, cols.lowerBound - 6) : cols.lowerBound, r2: rows.upperBound, c2: cols.upperBound)
        let cells = stretch(pane, rect, sheet)
        func box(_ row: Int, _ col: Int) -> CGRect { CGRect(x: origin.x + owner.columns[col], y: origin.y + owner.rows[row], width: owner.columns[col + 1] - owner.columns[col], height: owner.rows[row + 1] - owner.rows[row]) }
        UIColor.separator.withAlphaComponent(0.25).setFill()
        let area = box(rows.lowerBound, cols.lowerBound).union(box(rows.upperBound, cols.upperBound))
        for col in cols { context.fill(CGRect(x: origin.x + owner.columns[col + 1] - 0.5, y: area.minY, width: 0.5, height: area.height)) }
        for row in rows { context.fill(CGRect(x: area.minX, y: origin.y + owner.rows[row + 1] - 0.5, width: area.width, height: 0.5)) }
        for row in rows {
            for col in rect.c1...rect.c2 {
                guard let cell = cells[GridPoint(row: row, col: col)] else { continue }
                let frame = box(row, col)
                if let fill = cell.style?.fill.flatMap(Self.color) { fill.setFill(); context.fill(frame) }
                if let edges = cell.style?.bd {
                    UIColor.label.withAlphaComponent(0.7).setFill()
                    if edges.contains("t") { context.fill(CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: 1)) }
                    if edges.contains("b") { context.fill(CGRect(x: frame.minX, y: frame.maxY - 1, width: frame.width, height: 1)) }
                    if edges.contains("l") { context.fill(CGRect(x: frame.minX, y: frame.minY, width: 1, height: frame.height)) }
                    if edges.contains("r") { context.fill(CGRect(x: frame.maxX - 1, y: frame.minY, width: 1, height: frame.height)) }
                }
                guard !cell.text.isEmpty else { continue }
                if col >= cols.lowerBound { visible.append(cell) }
                draw(cell, in: frame, room: cell.align == "left" && cell.style?.wrap != true ? room(row, col, cells, sheet, owner) : 0, magnification: owner.magnification)
            }
        }
    }

    /// How far text may run over the empty cells after it.
    private func room(_ row: Int, _ col: Int, _ cells: [GridPoint: GridCellView], _ sheet: GridState.Sheet, _ owner: GridScrollView) -> CGFloat {
        var next = col + 1
        while next < sheet.cols, next < col + 8, cells[GridPoint(row: row, col: next)]?.text.isEmpty != false { next += 1 }
        return owner.columns[next] - owner.columns[col + 1]
    }

    private func draw(_ cell: GridCellView, in frame: CGRect, room: CGFloat, magnification: CGFloat) {
        let style = cell.style, size = CGFloat(style?.size ?? 13) * magnification
        var font = UIFont.monospacedDigitSystemFont(ofSize: size, weight: style?.b == true ? .bold : .regular)
        if style?.i == true, let italic = font.fontDescriptor.withSymbolicTraits(style?.b == true ? [.traitItalic, .traitBold] : .traitItalic) { font = UIFont(descriptor: italic, size: size) }
        let fill = style?.fill.flatMap(Self.color)
        let color = cell.error ? UIColor.systemRed : style?.color.flatMap(Self.color) ?? fill.map { $0.isLight ? .black : .white } ?? .label
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = cell.align == "right" ? .right : cell.align == "center" ? .center : .left
        // A number cut off without a sign would read as another number.
        paragraph.lineBreakMode = style?.wrap == true ? .byWordWrapping : .byTruncatingTail
        var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]
        if style?.u == true { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        if style?.s == true { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        let inner = CGRect(x: frame.minX + 5, y: frame.minY + 2, width: max(0, frame.width - 10 + room), height: max(0, frame.height - 4))
        let text = cell.text as NSString
        let height = min(inner.height, style?.wrap == true ? text.boundingRect(with: CGSize(width: inner.width, height: .greatestFiniteMagnitude), options: .usesLineFragmentOrigin, attributes: attributes, context: nil).height.rounded(.up) : font.lineHeight.rounded(.up))
        let y = style?.v == "top" ? inner.minY : style?.v == "middle" ? inner.midY - height / 2 : inner.maxY - height
        text.draw(with: CGRect(x: inner.minX, y: y, width: inner.width, height: height), options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: attributes, context: nil)
    }

    private func drawSelection(_ owner: GridScrollView, _ model: GridModel, _ context: CGContext) {
        let box = owner.place(model.selection), cell = owner.place(GridRect(r1: model.anchor.row, c1: model.anchor.col, r2: model.anchor.row, c2: model.anchor.col))
        guard !box.isNull else { return }
        context.saveGState()
        context.clip(to: CGRect(x: GridScrollView.headWidth, y: GridScrollView.headHeight, width: bounds.width, height: bounds.height))
        if !model.selection.single {
            accent.withAlphaComponent(0.14).setFill()
            context.fill(box)
            accent.setStroke()
            context.stroke(cell.insetBy(dx: 0.75, dy: 0.75), width: 1)
        }
        accent.setStroke()
        context.stroke(box.insetBy(dx: 0.5, dy: 0.5), width: 2)
        if let target = owner.fillTarget {
            context.setLineDash(phase: 0, lengths: [5, 4])
            context.stroke(owner.place(target).insetBy(dx: 0.5, dy: 0.5), width: 1.5)
            context.setLineDash(phase: 0, lengths: [])
        }
        if model.typing == nil {
            for point in [CGPoint(x: box.minX, y: box.minY), CGPoint(x: box.maxX, y: box.maxY)] { knob(point, context) }
            if model.canEdit {
                let grip = CGRect(x: box.midX - 9, y: box.maxY - 3, width: 18, height: 6)
                paper.setFill(); UIBezierPath(roundedRect: grip.insetBy(dx: -1.5, dy: -1.5), cornerRadius: 4.5).fill()
                accent.setFill(); UIBezierPath(roundedRect: grip, cornerRadius: 3).fill()
            }
        }
        context.restoreGState()
    }
    private func knob(_ point: CGPoint, _ context: CGContext) {
        paper.setFill(); context.fillEllipse(in: CGRect(x: point.x - 7, y: point.y - 7, width: 14, height: 14))
        accent.setFill(); context.fillEllipse(in: CGRect(x: point.x - 5.5, y: point.y - 5.5, width: 11, height: 11))
    }

    private func drawHeads(_ owner: GridScrollView, _ model: GridModel, _ bodyRows: ClosedRange<Int>?, _ bodyCols: ClosedRange<Int>?, _ fixedRows: ClosedRange<Int>?, _ fixedCols: ClosedRange<Int>?, _ offset: CGPoint, _ frozen: CGSize, _ context: CGContext) {
        let width = GridScrollView.headWidth, height = GridScrollView.headHeight, selection = model.selection
        head.setFill()
        context.fill(CGRect(x: 0, y: 0, width: bounds.width, height: height))
        context.fill(CGRect(x: 0, y: 0, width: width, height: bounds.height))
        let center = NSMutableParagraphStyle()
        center.alignment = .center
        func label(_ text: String, _ frame: CGRect, _ on: Bool) {
            if on { accent.withAlphaComponent(0.24).setFill(); context.fill(frame) }
            let font = UIFont.systemFont(ofSize: 11.5, weight: on ? .semibold : .regular)
            (text as NSString).draw(in: CGRect(x: frame.minX, y: frame.midY - font.lineHeight / 2, width: frame.width, height: font.lineHeight), withAttributes: [.font: font, .foregroundColor: on ? UIColor.label : UIColor.secondaryLabel, .paragraphStyle: center])
            UIColor.separator.withAlphaComponent(0.4).setFill()
        }
        func columns(_ range: ClosedRange<Int>?, _ shift: CGFloat, _ clip: CGRect) {
            guard let range else { return }
            context.saveGState(); context.clip(to: clip)
            for col in range {
                var frame = CGRect(x: width + owner.columns[col] - shift, y: 0, width: owner.columns[col + 1] - owner.columns[col], height: height)
                if let resizing = owner.resizing, resizing.col == col { frame.size.width = resizing.width }
                label(GridAddress.column(col), frame, col >= selection.c1 && col <= selection.c2)
                context.fill(CGRect(x: frame.maxX - 0.5, y: 4, width: 0.5, height: height - 8))
            }
            context.restoreGState()
        }
        func rows(_ range: ClosedRange<Int>?, _ shift: CGFloat, _ clip: CGRect) {
            guard let range else { return }
            context.saveGState(); context.clip(to: clip)
            for row in range {
                let frame = CGRect(x: 0, y: height + owner.rows[row] - shift, width: width, height: owner.rows[row + 1] - owner.rows[row])
                label("\(row + 1)", frame, row >= selection.r1 && row <= selection.r2)
            }
            context.restoreGState()
        }
        columns(bodyCols, offset.x, CGRect(x: width + frozen.width, y: 0, width: bounds.width, height: height))
        columns(fixedCols, 0, CGRect(x: width, y: 0, width: frozen.width, height: height))
        rows(bodyRows, offset.y, CGRect(x: 0, y: height + frozen.height, width: width, height: bounds.height))
        rows(fixedRows, 0, CGRect(x: 0, y: height, width: width, height: frozen.height))
        head.setFill()
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        if let resizing = owner.resizing {
            accent.setFill()
            context.fill(CGRect(x: owner.place(GridRect(r1: 0, c1: resizing.col, r2: 0, c2: resizing.col)).minX + resizing.width - 1, y: 0, width: 2, height: bounds.height))
        }
    }

    static func color(_ hex: String) -> UIColor? { Color(hex: hex).map { UIColor($0) } }
}

extension UIColor {
    /// Whether black text reads better on it than white.
    var isLight: Bool {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return red * 0.299 + green * 0.587 + blue * 0.114 > 0.6
    }
}
