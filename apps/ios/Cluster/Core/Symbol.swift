import SwiftUI
import UIKit

/// An icon by name: Cluster's own glyphs from the asset catalog (`cluster.board`,
/// `cluster.whiteboard`, the same artwork as the web and desktop apps), otherwise
/// an SF Symbol. Cluster glyphs are sized to sit where a symbol would.
struct Symbol: View {
    let name: String
    var size: CGFloat?
    @ScaledMetric(relativeTo: .body) private var scaled: CGFloat = 20

    var body: some View {
        if name.hasPrefix("cluster."), UIImage(named: name) != nil {
            Image(name).resizable().renderingMode(.template).scaledToFit().frame(width: size ?? scaled, height: size ?? scaled)
        } else {
            Image(systemName: name)
        }
    }
}
