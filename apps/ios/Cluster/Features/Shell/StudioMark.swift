import SwiftUI

/// The studio's name and logo, from the server's public setup status.
struct StudioBrand: Decodable, Equatable {
    let studioName: String?
    let studioLogoUrl: String?
}

/// Cluster's logo with the studio's beside it. The studio's never replaces Cluster's.
struct StudioMark: View {
    @Environment(AppModel.self) private var model
    var height: CGFloat = 28

    var body: some View {
        HStack(spacing: height * 0.36) {
            Image("Logo").resizable().scaledToFit().frame(height: height).accessibilityLabel("Cluster")
            if let url = model.studioLogoURL {
                Rectangle().fill(.secondary.opacity(0.5)).frame(width: 1, height: height * 0.7)
                AsyncImage(url: url) { image in
                    image.resizable().scaledToFit()
                } placeholder: { Color.clear }
                .frame(width: height, height: height)
                .clipShape(RoundedRectangle(cornerRadius: height * 0.22, style: .continuous))
                .accessibilityLabel(model.studio?.studioName ?? "Studio")
            }
        }
    }
}
