import SwiftUI

// Liquid Glass on iOS 26, with material stand-ins on iOS 17 and 18. Glass is
// for the layer that floats above content (controls, chips, composers);
// content itself stays on plain surfaces, per Apple's guidance.

extension View {
    @ViewBuilder
    func clusterGlass<S: Shape>(in shape: S, tint: Color? = nil, interactive: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(Self.glass(tint: tint, interactive: interactive), in: shape)
        } else {
            background((tint ?? .clear).opacity(0.25), in: shape)
                .background(.ultraThinMaterial, in: shape)
                .overlay(shape.stroke(Color.white.opacity(0.22), lineWidth: 0.5))
        }
    }

    @available(iOS 26.0, *)
    private static func glass(tint: Color?, interactive: Bool) -> Glass {
        var glass = Glass.regular
        if let tint { glass = glass.tint(tint) }
        if interactive { glass = glass.interactive() }
        return glass
    }

    @ViewBuilder
    func glassButton(prominent: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            if prominent { buttonStyle(.glassProminent) } else { buttonStyle(.glass) }
        } else {
            if prominent { buttonStyle(.borderedProminent) } else { buttonStyle(.bordered) }
        }
    }

    @ViewBuilder
    func minimizingTabBar() -> some View {
        if #available(iOS 26.0, *) { tabBarMinimizeBehavior(.onScrollDown) } else { self }
    }

    /// The ambient backdrop behind a screen's lists and scroll views.
    func clusterScreen() -> some View {
        scrollContentBackground(.hidden).background(ClusterBackdrop())
    }
}

/// Lets neighbouring glass shapes blend and morph into each other.
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 8
    @ViewBuilder var content: Content

    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) { content }
        } else {
            content
        }
    }
}

/// A soft brand glow for glass to refract: Cluster blue top-left, violet
/// top-right, fading into the system background. Optionally drifts.
struct ClusterBackdrop: View {
    var animated = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            Color(.systemGroupedBackground)
            if animated {
                TimelineView(.animation(minimumInterval: 1 / 30)) { context in
                    glow(phase: context.date.timeIntervalSinceReferenceDate)
                }
            } else {
                glow(phase: 0)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func glow(phase: Double) -> some View {
        let strength = scheme == .dark ? 1.0 : 0.6
        let blue = Color.clusterAccent.opacity(0.42 * strength)
        let violet = Color(red: 0.55, green: 0.42, blue: 1).opacity(0.28 * strength)
        let teal = Color(red: 0.2, green: 0.85, blue: 0.75).opacity(0.14 * strength)
        let drift = Float(sin(phase / 4) * 0.08)
        if #available(iOS 18.0, *) {
            MeshGradient(width: 3, height: 3, points: [
                [0, 0], [0.5, 0], [1, 0],
                [0, 0.45 + drift], [0.55 - drift, 0.35 + drift], [1, 0.4 - drift],
                [0, 1], [0.5, 1], [1, 1],
            ], colors: [
                blue, blue.opacity(0.5), violet,
                teal.opacity(0.6), .clear, violet.opacity(0.4),
                .clear, .clear, .clear,
            ])
        } else {
            ZStack {
                RadialGradient(colors: [blue, .clear], center: .topLeading, startRadius: 0, endRadius: 420)
                RadialGradient(colors: [violet, .clear], center: .topTrailing, startRadius: 0, endRadius: 360)
            }
        }
    }
}
