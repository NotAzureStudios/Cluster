import PhotosUI
import SwiftUI

/// The filters a Library search can hold, as typed: `taken:2026`, `place:"Santa Monica"`.
/// The server reads them; this only finds and changes them. Mirrors the web's media-query.ts.
enum MediaQuery {
    private static let names: [String: String] = [
        "taken": "taken", "date": "taken", "shot": "taken", "captured": "taken", "time": "time", "timeofday": "time",
        "place": "place", "location": "place", "near": "place", "where": "place", "city": "place", "country": "place",
        "camera": "camera", "device": "camera", "lens": "camera", "tag": "tag", "label": "tag", "text": "text", "says": "text",
        "has": "has", "with": "has", "missing": "missing", "without": "missing",
    ]
    private static let pattern = try! NSRegularExpression(pattern: #"(?:^|\s)([A-Za-z]+):(?:"([^"]*)"|'([^']*)'|([^\s"']+))"#)

    /// The keyboard types curly quotes; the server expects straight ones.
    static func plain(_ query: String) -> String {
        query.replacingOccurrences(of: "[\u{201C}\u{201D}]", with: "\"", options: .regularExpression)
            .replacingOccurrences(of: "[\u{2018}\u{2019}]", with: "'", options: .regularExpression)
    }

    private static func filters(_ query: String) -> [(range: NSRange, key: String, value: String)] {
        let text = query as NSString
        return pattern.matches(in: query, range: NSRange(location: 0, length: text.length)).compactMap { match in
            guard let key = names[text.substring(with: match.range(at: 1)).lowercased()] else { return nil }
            let value = (2...4).map { match.range(at: $0) }.first { $0.location != NSNotFound }.map { text.substring(with: $0) } ?? ""
            return (match.range, key, value.trimmingCharacters(in: .whitespaces))
        }
    }

    static func value(_ key: String, in query: String) -> String { filters(plain(query)).first { $0.key == key }?.value ?? "" }

    private static func removing(_ query: String, where matches: (String) -> Bool) -> String {
        let text = NSMutableString(string: query)
        for filter in filters(query).reversed() where matches(filter.key) { text.replaceCharacters(in: filter.range, with: " ") }
        return (text as String).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The query with one filter set, or removed when the value is empty.
    static func setting(_ key: String, to value: String, in query: String) -> String {
        let rest = removing(plain(query)) { $0 == key }
        let clean = value.replacingOccurrences(of: "\"", with: "").trimmingCharacters(in: .whitespaces)
        guard !clean.isEmpty else { return rest }
        let filter = "\(key):" + (clean.contains(where: \.isWhitespace) ? "\"\(clean)\"" : clean)
        return rest.isEmpty ? filter : "\(rest) \(filter)"
    }

    /// What's typed besides filters.
    static func words(_ query: String) -> String { removing(plain(query)) { _ in true } }
}

/// What there is to filter by, counted over the pictures you can see.
struct MediaFacets: Decodable {
    struct Entry: Decodable, Hashable { let value: String; let count: Int }
    let years: [Entry]
    let places: [Entry]
    let cameras: [Entry]
    let tags: [Entry]

    /// Towns, without the region and country that follow.
    var towns: [Entry] {
        var seen = Set<String>()
        return places.compactMap { place in
            let town = place.value.split(separator: ",").first.map(String.init) ?? place.value
            return seen.insert(town).inserted ? Entry(value: town, count: place.count) : nil
        }
    }
}

/// A picture to search with: one from outside the Library (data) or one already in it (itemId).
struct LibraryPicture {
    let title: String
    var image: UIImage?
    var data: String?
    var itemId: String?

    /// The model looks at 224 pixels, so a small copy finds the same pictures and sends in an instant.
    init?(_ image: UIImage) {
        let short = min(image.size.width, image.size.height)
        guard short > 0 else { return nil }
        let scale = min(1, 512 / short)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let size = CGSize(width: max(1, image.size.width * scale), height: max(1, image.size.height * scale))
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let jpeg = small.jpegData(compressionQuality: 0.9) else { return nil }
        title = "Your picture"
        self.image = small
        data = "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }

    init(item: LibraryItem) {
        title = "Similar to \(item.title)"
        itemId = item.id
    }
}

/// Library results: what matched, and pictures that show what was typed.
struct LibraryResults {
    var items: [LibraryItem]
    var alike: [LibraryItem] = []
}

/// Search with a picture, and the filters, in one menu.
struct LibrarySearchMenu: View {
    @Binding var query: String
    let facets: MediaFacets?
    let changed: () -> Void
    let photos: () -> Void
    let camera: () -> Void

    private static let taken = [("today", "Today"), ("thisweek", "This week"), ("thismonth", "This month"), ("lastmonth", "Last month")]
    private static let times = [("morning", "Morning"), ("afternoon", "Afternoon"), ("evening", "Evening"), ("night", "Night")]

    var body: some View {
        Menu {
            Section("Search with a picture") {
                Button("From Photos", systemImage: "photo") { photos() }
                if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Take a photo", systemImage: "camera") { camera() } }
            }
            if let facets {
                Section("Pictures and videos") {
                    if !facets.years.isEmpty {
                        choice("Taken", "calendar", "taken", Self.taken + counted(facets.years))
                        choice("Time of day", "clock", "time", Self.times)
                    }
                    if !facets.places.isEmpty { choice("Place", "mappin.and.ellipse", "place", counted(facets.towns)) }
                    if !facets.cameras.isEmpty { choice("Camera", "camera.aperture", "camera", counted(facets.cameras)) }
                    if !facets.tags.isEmpty { choice("Shows", "sparkles", "tag", counted(facets.tags)) }
                }
            }
            if filtering { Button("Clear filters", systemImage: "xmark", role: .destructive) { query = MediaQuery.words(query); changed() } }
        } label: {
            Image(systemName: filtering ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
        .accessibilityLabel("Search options")
    }

    private var filtering: Bool { MediaQuery.words(query) != MediaQuery.plain(query).split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    private func counted(_ entries: [MediaFacets.Entry]) -> [(String, String)] { entries.prefix(40).map { ($0.value, "\($0.value) (\($0.count))") } }

    private func choice(_ title: String, _ symbol: String, _ key: String, _ options: [(String, String)]) -> some View {
        let current = MediaQuery.value(key, in: query)
        // A filter typed by hand still shows as the chosen one.
        let extra = current.isEmpty || options.contains { $0.0 == current } ? [] : [(current, current)]
        return Picker(selection: Binding(get: { current }, set: { query = MediaQuery.setting(key, to: $0, in: query); changed() })) {
            Text("Any").tag("")
            ForEach(extra + options, id: \.0) { option in Text(option.1).tag(option.0) }
        } label: { Label(title, systemImage: symbol) }
        .pickerStyle(.menu)
    }
}

/// The picture being searched with, above its results.
struct LibraryPictureRow: View {
    let picture: LibraryPicture
    let clear: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Group {
                if let image = picture.image { Image(uiImage: image).resizable().scaledToFill() }
                else { Image(systemName: "photo.on.rectangle.angled").foregroundStyle(Color.clusterAccent) }
            }
            .frame(width: 44, height: 44)
            .background(Color.clusterAccent.opacity(0.15))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            Text(picture.title).font(.cBody).lineLimit(1)
            Spacer(minLength: 0)
            Button("Stop searching with this picture", systemImage: "xmark.circle.fill", action: clear)
                .labelStyle(.iconOnly)
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
        }
    }
}

/// The photo picker and camera behind "Search with a picture".
struct LibraryPicturePicking: ViewModifier {
    @Binding var showingPhotos: Bool
    @Binding var showingCamera: Bool
    let picked: (LibraryPicture?) -> Void
    @State private var photo: PhotosPickerItem?

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: $showingPhotos, selection: $photo, matching: .images)
            .onChange(of: photo) { _, item in
                guard let item else { return }
                photo = nil
                Task {
                    let data = try? await item.loadTransferable(type: Data.self)
                    picked(data.flatMap(UIImage.init(data:)).flatMap { LibraryPicture($0) })
                }
            }
            .fullScreenCover(isPresented: $showingCamera) {
                CameraPicker(photosOnly: true) { url in
                    showingCamera = false
                    guard let url else { return }
                    picked(UIImage(contentsOfFile: url.path).flatMap { LibraryPicture($0) })
                }
                .ignoresSafeArea()
            }
    }
}
