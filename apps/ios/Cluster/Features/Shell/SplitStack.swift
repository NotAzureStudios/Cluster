import SwiftUI

/// Where a tab is: the screen beside its list, and what's open above that.
/// Folding iPhone Duo or resizing an iPad window changes how it's shown, not this.
struct SplitPath {
    private(set) var first: Route?
    /// Bumped on every open, so opening the same screen again starts it afresh.
    private(set) var visit = 0
    var above: [Route] = []
    var compactColumn = NavigationSplitViewColumn.sidebar

    mutating func open(_ route: Route) {
        if first != route || !above.isEmpty { visit += 1 }
        first = route
        above = []
        compactColumn = .detail
    }

    /// Leaves the screen beside the list, after it was deleted for example.
    mutating func close() {
        first = nil
        above = []
        compactColumn = .sidebar
    }
}

/// A tab's list with the open screen beside it. Narrow screens show one at a
/// time, as a navigation stack does. The system folds, unfolds and keeps clear
/// of the hinge without losing sheets, drafts or the place in either column.
struct SplitStack<List: View, Placeholder: View>: View {
    // Read here: inside its column the list always counts as narrow.
    @Environment(\.horizontalSizeClass) private var width
    @State private var columns = NavigationSplitViewVisibility.all
    @Binding var path: SplitPath
    @ViewBuilder var list: List
    @ViewBuilder var placeholder: Placeholder

    // The system reports where it is on every layout. Storing an unchanged value
    // would redraw, lay out and report again, without end.
    private var compactColumn: Binding<NavigationSplitViewColumn> {
        Binding { path.compactColumn } set: { if $0 != path.compactColumn { path.compactColumn = $0 } }
    }
    private var above: Binding<[Route]> {
        Binding { path.above } set: { if $0 != path.above { path.above = $0 } }
    }

    var body: some View {
        NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: compactColumn) {
            list
                .environment(\.openRoute, OpenRoute(current: width == .regular ? path.first : nil, beside: width == .regular) { path.open($0) })
                .listStyle(.insetGrouped)
                .navigationSplitViewColumnWidth(min: 300, ideal: 360, max: 440)
                .toolbar(removing: .sidebarToggle)
        } detail: {
            NavigationStack(path: above) {
                Group {
                    if let first = path.first {
                        RouteView(route: first).id("\(path.visit)")
                    } else {
                        placeholder
                    }
                }
                .environment(\.closeDetail) { path.close() }
                .clusterRoutes()
            }
            // Lets several tiles in one list row each push their own screen: a row
            // of NavigationLinks would all fire together.
            .environment(\.pushRoute, PushRoute { route in path.above.append(route) })
        }
        .navigationSplitViewStyle(.balanced)
        // A chat, ticket, card or canvas on top of a phone's stack hides the tab
        // bar, as Messages does. Set here: inside a split's column the system
        // doesn't pass it on to the tab bar.
        .toolbar(width == .compact && topRoute?.hidesTabBar == true ? .hidden : .automatic, for: .tabBar)
        .background(ClusterBackdrop())
    }

    /// What's showing on a phone: the last screen pushed, or the one beside the list.
    private var topRoute: Route? {
        if let last = path.above.last { return last }
        return path.compactColumn == .detail ? path.first : nil
    }
}

extension SplitStack where Placeholder == NothingOpen {
    init(path: Binding<SplitPath>, nothing: String, symbol: String, @ViewBuilder list: () -> List) {
        self.init(path: path, list: list) { NothingOpen(text: nothing, symbol: symbol) }
    }
}

struct NothingOpen: View {
    let text: String
    let symbol: String
    var body: some View {
        ContentUnavailableView(text, systemImage: symbol)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(ClusterBackdrop())
    }
}

struct OpenRoute: Equatable {
    /// The marked link, when the list and what it opened show together.
    let current: Route?
    let beside: Bool
    let open: (Route) -> Void

    // `open` always leads to the same split, so a redraw needn't pass it on.
    static func == (a: OpenRoute, b: OpenRoute) -> Bool { a.current == b.current && a.beside == b.beside }
}

struct PushRoute: Equatable {
    let push: (Route) -> Void
    // Always pushes onto the same stack, so a redraw needn't pass it on.
    static func == (a: PushRoute, b: PushRoute) -> Bool { true }
}

private struct OpenRouteKey: EnvironmentKey { static let defaultValue: OpenRoute? = nil }
private struct PushRouteKey: EnvironmentKey { static let defaultValue: PushRoute? = nil }
private struct CloseDetailKey: EnvironmentKey { static let defaultValue: () -> Void = {} }

extension EnvironmentValues {
    /// Set inside a split's list, where links open beside it instead of on top.
    var openRoute: OpenRoute? {
        get { self[OpenRouteKey.self] }
        set { self[OpenRouteKey.self] = newValue }
    }
    /// Call with `dismiss()` when the screen's subject is gone: beside a list there's nothing to go back to.
    var closeDetail: () -> Void {
        get { self[CloseDetailKey.self] }
        set { self[CloseDetailKey.self] = newValue }
    }
    /// Pushes onto the stack beside a split's list.
    var pushRoute: PushRoute? {
        get { self[PushRouteKey.self] }
        set { self[PushRouteKey.self] = newValue }
    }
}

/// A link to a screen. In a split's list it opens beside the list and stays
/// marked; anywhere else it pushes.
struct RouteLink<Label: View>: View {
    @Environment(\.openRoute) private var split
    let value: Route
    @ViewBuilder var label: Label

    var body: some View {
        if let split {
            let open = split.current == value
            Button { split.open(value) } label: {
                HStack(spacing: 8) {
                    label.frame(maxWidth: .infinity, alignment: .leading)
                    if !split.beside {
                        Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(.tertiary)
                    }
                }
                .contentShape(Rectangle())
            }
            .foregroundStyle(.primary)
            .listRowBackground(open ? Color.clusterAccent.opacity(0.22) : nil)
            .accessibilityAddTraits(open ? .isSelected : [])
        } else {
            NavigationLink(value: value) { label }
        }
    }
}

/// A square shortcut with an icon over a short name, several to a row: the
/// places a screen links to, without a full row each.
struct ShortcutTile: View {
    @Environment(\.openRoute) private var split
    @Environment(\.pushRoute) private var push
    let title: String
    let symbol: String
    let route: Route

    var body: some View {
        // Buttons, not NavigationLinks: several links in one list row all fire at once.
        Group {
            if let split {
                Button { split.open(route) } label: { tile(marked: split.current == route) }
            } else if let push {
                Button { push.push(route) } label: { tile(marked: false) }
            } else {
                NavigationLink(value: route) { tile(marked: false) }
            }
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(title)
    }

    private func tile(marked: Bool) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.title3).foregroundStyle(Color.clusterAccent).frame(height: 24)
            Text(title).font(.cFootnote.weight(.medium)).foregroundStyle(.primary).lineLimit(1).minimumScaleFactor(0.75)
        }
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, minHeight: 66)
        .background(marked ? Color.clusterAccent.opacity(0.22) : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// A grid of shortcut tiles as one list row, with no card behind it.
struct ShortcutGrid<Content: View>: View {
    var columns = 4
    @ViewBuilder var content: Content
    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: columns), spacing: 8) { content }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
    }
}

/// The same for a toolbar: only an icon.
struct RouteButton: View {
    @Environment(\.openRoute) private var split
    let title: String
    let symbol: String
    let route: Route

    var body: some View {
        if let split {
            Button(title, systemImage: symbol) { split.open(route) }
        } else {
            NavigationLink(value: route) { Label(title, systemImage: symbol) }
        }
    }
}
