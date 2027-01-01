import AVKit
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

struct LibraryView: View {
    @State private var path = SplitPath()

    var body: some View {
        SplitStack(path: $path, nothing: "No folder open", symbol: "books.vertical") {
            LibraryFolderView(folderId: nil, title: "Library")
        }
    }
}

/// One folder: subfolders, then files, newest first. Search covers the whole
/// Library, by words, filters or a picture. Files open in Quick Look; videos stream.
struct LibraryFolderView: View {
    @Environment(AppModel.self) private var model
    let folderId: String?
    let title: String

    @State private var query = ""
    @State private var preview: URL?
    @State private var video: LibraryItem?
    @State private var creation: LibraryItem?
    @State private var making: SuiteKind?
    @State private var opening: String?
    @State private var error: String?
    @State private var photos: [PhotosPickerItem] = []
    @State private var showingPhotos = false
    @State private var showingCamera = false
    @State private var showingFiles = false
    @State private var upload: (name: String, progress: Double)?
    @State private var reloadToken = 0
    @State private var renaming: LibraryItem?
    @State private var newName = ""
    @State private var moving: LibraryItem?
    @State private var sharing: LibraryItem?
    @State private var linking: LibraryItem?
    @State private var styling: LibraryItem?
    @State private var creatingFolder = false
    @State private var trashing: (item: LibraryItem, preview: LibraryActions.TrashPreview?)?
    /// Packets waiting on you, or nil when Packets is off for you.
    @State private var packets: Int?
    @State private var picture: LibraryPicture?
    @State private var facets: MediaFacets?
    @State private var searchingPhotos = false
    @State private var searchingCamera = false

    var body: some View {
        // A search loads again in place, dimming the old results until it's back.
        Loader(key: reloadToken, load: load) { results, reload in
            let items = results.items
            List {
                if let picture { Section { LibraryPictureRow(picture: picture) { search(with: nil) } } }
                if folderId == nil, query.isEmpty, picture == nil {
                    Section {
                        if let packets {
                            RouteLink(value: Route.packets) {
                                HStack {
                                    Label("Packets", systemImage: "shippingbox")
                                    Spacer()
                                    if packets > 0 { Pill(text: "\(packets) to finish", color: .orange) }
                                }
                            }
                        }
                        RouteLink(value: Route.inventory) { Label("Inventory", systemImage: "camera.on.rectangle") }
                    }
                }
                if items.isEmpty { EmptyNote(text: query.isEmpty && picture == nil ? "This folder is empty" : "No matches") }
                let folders = items.filter(\.isFolder)
                let files = items.filter { !$0.isFolder }
                if !folders.isEmpty {
                    Section {
                        ForEach(folders) { folder in
                            RouteLink(value: Route.folder(id: folder.id, title: folder.title)) { LibraryRow(item: folder) }
                                .contextMenu { manageMenu(folder) }
                        }
                    }
                }
                if !files.isEmpty { Section { fileRows(files) } }
                if !results.alike.isEmpty { Section("Pictures that show this") { fileRows(results.alike) } }
            }
            .task {
                facets = try? await model.client.get("/api/library/media-facets", as: MediaFacets.self)
                guard folderId == nil else { return }
                packets = (try? await model.client.get("/api/packets", as: PacketList.self))?.packets.filter(\.needsMe).count
            }
            .onChange(of: photos) { _, picked in
                guard !picked.isEmpty else { return }
                let items = picked
                photos = []
                Task { for item in items { await uploadPhoto(item) }; await settle(reload) }
            }
            .fileImporter(isPresented: $showingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                guard case let .success(urls) = result else { return }
                Task { for url in urls { await uploadFile(url) }; await settle(reload) }
            }
            .fullScreenCover(isPresented: $showingCamera) {
                CameraPicker { url in
                    showingCamera = false
                    guard let url else { return }
                    Task { await send(url, name: url.lastPathComponent); await settle(reload) }
                }
                .ignoresSafeArea()
            }
        }
        // Outside the loader, so the field is there from the start.
        .searchable(text: $query, prompt: "Search the Library")
        .onSubmit(of: .search) { reloadToken += 1 }
        .onChange(of: query) { _, value in if value.isEmpty { reloadToken += 1 } }
        .errorNotice($error)
        .navigationTitle(title)
        .modifier(LibraryPicturePicking(showingPhotos: $searchingPhotos, showingCamera: $searchingCamera) { picked in
            if let picked { search(with: picked) } else { error = "That picture couldn't be read." }
        })
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                LibrarySearchMenu(query: $query, facets: facets, changed: { reloadToken += 1 }, photos: { searchingPhotos = true }, camera: { searchingCamera = true })
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Photos and videos", systemImage: "photo.on.rectangle") { showingPhotos = true }
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button("Take photo or video", systemImage: "camera") { showingCamera = true }
                    }
                    Button("Files", systemImage: "folder") { showingFiles = true }
                    Divider()
                    ForEach(SuiteKind.allCases) { kind in Button("New \(kind.rawValue)", systemImage: kind.icon) { making = kind } }
                    Button("New folder", systemImage: "folder.badge.plus") { creatingFolder = true }
                } label: {
                    Image(systemName: "plus")
                }
                .disabled(upload != nil)
                .accessibilityLabel("Add")
            }
        }
        .photosPicker(isPresented: $showingPhotos, selection: $photos, maxSelectionCount: 20, matching: .any(of: [.images, .videos]))
        .sheet(isPresented: $creatingFolder) { FolderSheet(parentId: folderId) { reloadToken += 1 } }
        .onChange(of: model.newNoteRequested, initial: true) { _, asked in
            if asked && folderId == nil { model.newNoteRequested = false; making = .note }
        }
        .sheet(item: $styling) { folder in FolderSheet(parentId: folderId, editing: folder) { reloadToken += 1 } }
        .sheet(item: $sharing) { folder in FolderAccessView(folder: folder) }
        .sheet(item: $linking) { item in ShareLinkSheet(itemId: item.id, title: item.title) }
        .sheet(item: $moving) { item in
            MoveSheet(item: item) { parent in
                try await LibraryActions(client: model.client).move(item, to: parent)
                reloadToken += 1
            }
        }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { if let item = renaming { Task { await run { try await LibraryActions(client: model.client).rename(item, to: newName) } } } }
        }
        .confirmationDialog(trashTitle, isPresented: Binding(get: { trashing != nil }, set: { if !$0 { trashing = nil } }), titleVisibility: .visible) {
            Button("Move to Trash", role: .destructive) {
                if let pending = trashing { Task { await run { try await LibraryActions(client: model.client).trash(pending.item, preview: pending.preview) } } }
            }
        } message: {
            if let preview = trashing?.preview, preview.affected > 1 { Text("\(preview.affected - 1) items inside go with it. You can restore them from Trash on the web.") }
        }
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { item in StreamingVideo(item: item) }
        .fullScreenCover(item: $creation, onDismiss: { reloadToken += 1 }) { SuiteItemView(item: $0) }
        .fullScreenCover(item: $making, onDismiss: { reloadToken += 1 }) { NewSuiteItemView(kind: $0, parentId: folderId) }
        .safeAreaInset(edge: .bottom) {
            if let upload {
                HStack(spacing: 12) {
                    ProgressView(value: upload.progress).frame(width: 60)
                    Text("Uploading \(upload.name)").font(.cFootnote).lineLimit(1)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .clusterGlass(in: Capsule())
                .padding(.bottom, 8)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.snappy, value: upload == nil)
    }

    @ViewBuilder
    private func fileRows(_ files: [LibraryItem]) -> some View {
        ForEach(files) { item in
            Button { open(item) } label: {
                LibraryRow(item: item, busy: opening == item.id)
            }
            .buttonStyle(.plain)
            .contextMenu { manageMenu(item) }
            .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { askTrash(item) } }
        }
    }

    private func search(with picture: LibraryPicture?) {
        self.picture = picture
        error = nil
        if picture != nil { query = "" }
        reloadToken += 1
    }

    private func load() async throws -> LibraryResults {
        var parameters = ["section": "folder", "includeContext": "0", "sort": "updated-desc", "limit": "200", "status": "active"]
        if let picture { return await matches(picture, parameters) }
        if let term = MediaQuery.plain(query).nonEmpty {
            parameters["scope"] = "all"
            parameters["q"] = term
        } else {
            parameters["scope"] = "folder"
            parameters["parentId"] = folderId ?? "root"
        }
        let page = try await model.client.get("/api/library/workspace?\(Self.encoded(parameters))", as: LibraryPage.self)
        let items = page.items.sorted { a, b in a.isFolder != b.isFolder ? a.isFolder : (a.updatedAt ?? .distantPast) > (b.updatedAt ?? .distantPast) }
        guard MediaQuery.words(query).count >= 3 else { return LibraryResults(items: items) }
        // Extra to the real matches, so any failure just leaves them out.
        parameters["limit"] = "24"
        parameters["sure"] = "1"
        let known = Set(items.map(\.id))
        let alike = (try? await model.client.get("/api/library/picture-search?\(Self.encoded(parameters))", as: LibraryPage.self))?.items ?? []
        return LibraryResults(items: items, alike: alike.filter { !known.contains($0.id) })
    }

    /// Best match first, as the server ranked them.
    private func matches(_ picture: LibraryPicture, _ base: [String: String]) async -> LibraryResults {
        var parameters = base
        parameters["scope"] = "all"
        parameters["limit"] = "80"
        if let term = MediaQuery.plain(query).nonEmpty { parameters["q"] = term }
        do {
            let page: LibraryPage
            if let data = picture.data {
                page = try await model.client.call("POST", "/api/library/picture-search", parameters.merging(["picture": data]) { _, new in new }, as: LibraryPage.self)
            } else {
                parameters["similarTo"] = picture.itemId
                page = try await model.client.get("/api/library/picture-search?\(Self.encoded(parameters))", as: LibraryPage.self)
            }
            error = nil
            return LibraryResults(items: page.items)
        } catch {
            if !(error is CancellationError) { self.error = error.localizedDescription }
            return LibraryResults(items: [])
        }
    }

    private static func encoded(_ parameters: [String: String]) -> String {
        var components = URLComponents()
        components.queryItems = parameters.map { URLQueryItem(name: $0.key, value: $0.value) }
        return components.percentEncodedQuery ?? ""
    }

    private func open(_ item: LibraryItem) {
        error = nil
        if item.type == "link", let link = item.externalUrl, let url = URL(string: link) {
            UIApplication.shared.open(url)
            return
        }
        if item.isCreation { creation = item; return }
        if item.mimeGroup == "video", item.fileUrl != nil { video = item; return }
        guard let path = item.fileUrl else {
            error = "Open \(item.title) in Cluster on the web."
            return
        }
        opening = item.id
        Task {
            do { preview = try await model.client.download(path, fileName: item.fileName) }
            catch { self.error = error.localizedDescription }
            opening = nil
        }
    }

    private func uploadPhoto(_ item: PhotosPickerItem) async {
        do {
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }),
               let movie = try await item.loadTransferable(type: PickedMovie.self) {
                await send(movie.url, name: movie.url.lastPathComponent)
            } else if let data = try await item.loadTransferable(type: Data.self) {
                // HEIC doesn't preview in most browsers; store photos as JPEG.
                let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.9) ?? data
                let url = FileManager.default.temporaryDirectory.appending(path: "Photo \(Format.fileStamp()).jpg")
                try jpeg.write(to: url)
                await send(url, name: url.lastPathComponent)
            }
        } catch {
            self.error = "Couldn't read that item from Photos."
        }
    }

    private func uploadFile(_ url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let copy = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString).appending(path: url.lastPathComponent)
            try FileManager.default.createDirectory(at: copy.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: url, to: copy)
            await send(copy, name: url.lastPathComponent)
        } catch {
            self.error = "Couldn't read \(url.lastPathComponent)."
        }
    }

    private func send(_ url: URL, name: String) async {
        let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        upload = (name, 0)
        do {
            let id = try await model.client.upload(url, name: name, mimeType: mime) { value in
                Task { @MainActor in upload = (name, value) }
            }
            try await model.client.call("POST", "/api/library/transfers/finalize", [
                "uploadId": id, "parentId": (folderId as Any?) ?? NSNull(), "ownerId": (model.user?.id as Any?) ?? NSNull(),
                "originalName": name, "mimeType": mime, "conflictPolicy": "rename", "classification": "internal", "tags": [String](),
            ])
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        upload = nil
    }

    /// The server files uploads in the background; give it a moment.
    @ViewBuilder
    private func manageMenu(_ item: LibraryItem) -> some View {
        Button("Rename", systemImage: "pencil") { newName = item.title; renaming = item }
        if ["image", "video"].contains(item.mimeGroup ?? "") { Button("Find similar pictures", systemImage: "photo.on.rectangle.angled") { search(with: LibraryPicture(item: item)) } }
        if item.isFolder { Button("Color and icon", systemImage: "paintpalette") { styling = item } }
        Button("Move", systemImage: "folder") { moving = item }
        if item.isFolder { Button("Share", systemImage: "person.badge.plus") { sharing = item } }
        Button("Share link", systemImage: "link") { linking = item }
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive) { askTrash(item) }
    }

    private var trashTitle: String { trashing.map { "Delete \($0.item.title)?" } ?? "" }

    private func askTrash(_ item: LibraryItem) {
        Task {
            do { trashing = (item, try await LibraryActions(client: model.client).previewTrash(item)) }
            catch { self.error = error.localizedDescription }
        }
    }

    private func run(_ action: () async throws -> Void) async {
        do { try await action(); error = nil } catch { self.error = error.localizedDescription }
        try? await Task.sleep(for: .milliseconds(600))
        reloadToken += 1
    }

    private func settle(_ reload: () async -> Void) async {
        try? await Task.sleep(for: .seconds(1.5))
        await reload()
    }
}

struct LibraryRow: View {
    @Environment(AppModel.self) private var model
    let item: LibraryItem
    var busy = false

    var body: some View {
        HStack(spacing: 12) {
            thumbnail
                .frame(width: 44, height: 44)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title).font(.cBody).lineLimit(2)
                Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer(minLength: 0)
            if busy { ProgressView() }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }

    private var detail: String {
        if item.isFolder { return item.childCount.map { $0 == 1 ? "1 item" : "\($0) items" } ?? "Folder" }
        var parts: [String] = []
        if let seconds = item.matchSeconds { parts.append("At \(Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)))") }
        if let size = item.sizeBytes, size > 0 { parts.append(ByteCountFormatter.string(fromByteCount: size, countStyle: .file)) }
        if let ext = item.extension?.nonEmpty { parts.append(ext.uppercased()) } else if item.type != "file" { parts.append(item.type.capitalized) }
        if let updated = item.updatedAt { parts.append(Format.relative(updated)) }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private var thumbnail: some View {
        if item.mimeGroup == "image", let path = item.fileUrl, let api = model.api {
            AsyncImage(url: api.url(for: path)) { image in image.resizable().scaledToFill() } placeholder: { symbol }
        } else {
            symbol
        }
    }

    private var symbol: some View {
        let (name, tint): (String, Color) = switch item.isFolder ? "folder" : item.type == "file" ? (item.mimeGroup ?? "file") : item.type {
        case "folder": ("folder.fill", .clusterAccent)
        case "image": ("photo", .teal)
        case "video": ("film", .purple)
        case "audio": ("waveform", .pink)
        case "pdf": ("doc.richtext", .red)
        case "note": ("note.text", .orange)
        case "link": ("link", .blue)
        case "whiteboard": ("cluster.whiteboard", .indigo)
        case "form": ("list.bullet.rectangle", .green)
        case "grid": ("tablecells", .mint)
        case "deck": ("rectangle.on.rectangle.angled", .pink)
        case "palette": ("paintpalette", .purple)
        case "board": ("cluster.board", .blue)
        case "archive": ("archivebox", .brown)
        default: ("doc", .gray)
        }
        let folderTint = item.isFolder ? Color(hex: item.folderColor) ?? tint : tint
        return ZStack {
            folderTint.opacity(0.15)
            if item.isFolder {
                IconGlyph(id: item.folderIcon, fallback: FolderLook.symbol(item.folderIcon)).frame(width: 20, height: 20).foregroundStyle(folderTint)
            } else {
                Symbol(name: name, size: 20).font(.system(size: 18, weight: .medium)).foregroundStyle(folderTint)
            }
        }
    }
}

struct PickedMovie: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in SentTransferredFile(movie.url) } importing: { received in
            let copy = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString).appending(path: received.file.lastPathComponent)
            try FileManager.default.createDirectory(at: copy.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedMovie(url: copy)
        }
    }
}

/// Streams a server video (Library or chat) with the session cookie.
struct StreamingVideo: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let path: String?
    var start: Double?
    @State private var player: AVPlayer?

    init(item: LibraryItem) { path = item.fileUrl; start = item.matchSeconds }
    init(path: String) { self.path = path }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            if let player { VideoPlayer(player: player).ignoresSafeArea() }
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.system(size: 15, weight: .bold)).frame(width: 30, height: 30)
            }
            .glassButton()
            .buttonBorderShape(.circle)
            .padding()
            .accessibilityLabel("Close")
        }
        .onAppear {
            guard let api = model.api, let path else { return }
            let asset = AVURLAsset(url: api.url(for: path), options: [AVURLAssetHTTPCookiesKey: api.cookies])
            let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
            self.player = player
            if let start { player.seek(to: CMTime(seconds: start, preferredTimescale: 600)) }
            player.play()
        }
        .onDisappear { player?.pause() }
    }
}

/// The system camera for a photo or video, saved to a temporary file.
struct CameraPicker: UIViewControllerRepresentable {
    var photosOnly = false
    let done: (URL?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = photosOnly ? [UTType.image.identifier] : [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (URL?) -> Void
        init(done: @escaping (URL?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let stamp = Format.fileStamp()
            if let movie = info[.mediaURL] as? URL {
                let copy = FileManager.default.temporaryDirectory.appending(path: "Video \(stamp).\(movie.pathExtension)")
                try? FileManager.default.copyItem(at: movie, to: copy)
                done(copy)
            } else if let image = info[.originalImage] as? UIImage, let data = image.jpegData(compressionQuality: 0.9) {
                let url = FileManager.default.temporaryDirectory.appending(path: "Photo \(stamp).jpg")
                done((try? data.write(to: url)) != nil ? url : nil)
            } else {
                done(nil)
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// One Library item opened from elsewhere (a chat message): a folder opens as
/// a folder, anything else as a row that opens like it does in the Library.
struct LibraryItemView: View {
    @Environment(AppModel.self) private var model
    let itemId: String
    @State private var preview: URL?
    @State private var video: LibraryItem?
    @State private var creation: LibraryItem?
    @State private var opening = false
    @State private var error: String?
    @State private var linking: LibraryItem?

    var body: some View {
        Loader(load: { try await model.client.get("/api/library/\(itemId)", as: LibraryItem.self) }) { item, _ in
            if item.isFolder {
                LibraryFolderView(folderId: item.id, title: item.title)
            } else {
                List {
                    Button { open(item) } label: { LibraryRow(item: item, busy: opening) }
                        .buttonStyle(.plain)
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                .navigationTitle(item.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Share link", systemImage: "link") { linking = item }
                    }
                }
                .sheet(item: $linking) { item in ShareLinkSheet(itemId: item.id, title: item.title) }
                .task { open(item) }
            }
        }
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { item in StreamingVideo(item: item) }
        .fullScreenCover(item: $creation) { SuiteItemView(item: $0) }
    }

    private func open(_ item: LibraryItem) {
        error = nil
        if item.type == "link", let link = item.externalUrl, let url = URL(string: link) { UIApplication.shared.open(url); return }
        if item.isCreation { creation = item; return }
        if item.mimeGroup == "video", item.fileUrl != nil { video = item; return }
        guard let path = item.fileUrl else { error = "Open \(item.title) in Cluster on the web."; return }
        opening = true
        Task {
            do { preview = try await model.client.download(path, fileName: item.fileName) }
            catch { self.error = error.localizedDescription }
            opening = false
        }
    }
}
