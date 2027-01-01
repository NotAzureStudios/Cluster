import PhotosUI
import SwiftUI

/// A deck opened full-screen: the slide to work on, what's selected, and the strip of slides.
struct DeckView: View {
    @Environment(AppModel.self) private var app
    let itemId: String
    let title: String

    var body: some View { DeckScreen(model: DeckModel(id: itemId, client: app.client), title: title) }
}

private struct DeckScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.verticalSizeClass) private var height
    @State var model: DeckModel
    let title: String
    @State private var presenting = false
    @State private var linking = false
    @State private var styling = false
    @State private var renaming = false
    @State private var writingNotes = false
    @State private var name = ""
    @State private var photo: PhotosPickerItem?
    @State private var pickingPhoto = false
    @State private var adding = false
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            content
                .clusterScreen()
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
        }
        .task { await model.load() }
        .onDisappear { Task { await model.save() } }
        .fullScreenCover(isPresented: $presenting) {
            if let deck = model.deck { DeckPresenter(deck: deck, start: model.slide?.id, media: model.url) { model.slideId = $0 } }
        }
        .sheet(isPresented: $linking) { ShareLinkSheet(itemId: model.id, title: model.title) }
        .sheet(isPresented: $styling) { DeckStyleView(model: model) }
        .sheet(isPresented: $writingNotes) {
            TextSheet(title: "Notes", prompt: "Only you see these while presenting", text: model.slide?.notes ?? "") { text in model.changeSlide { $0.notes = String(text.prefix(8000)) } }
        }
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            let target = model.element?.kind == "image" ? model.selected : nil
            adding = true
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) { await model.addPicture(data, replacing: target) } else { model.notice = "That picture couldn't be read." }
                adding = false
            }
        }
        .alert("Name", isPresented: $renaming) {
            TextField("Name", text: $name)
            Button("Save") { model.rename(name) }
            Button("Cancel", role: .cancel) {}
        }
        .alert(model.notice ?? "", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {}
    }

    // MARK: Layout

    @ViewBuilder private var content: some View {
        if case .failed(let problem) = model.status {
            ContentUnavailableView("Couldn't open this deck", systemImage: "rectangle.on.rectangle", description: Text(problem))
        } else if let deck = model.deck, let slide = model.slide {
            // Wide or on its side: the slides go beside the one being worked on.
            if width == .regular || height == .compact {
                HStack(spacing: 0) {
                    strip(deck, axis: .vertical).frame(width: 168)
                    work(deck, slide)
                }
            } else {
                work(deck, slide).safeAreaInset(edge: .bottom, spacing: 0) { if !typing { strip(deck, axis: .horizontal).background(.bar) } }
            }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func work(_ deck: DeckDocument, _ slide: DeckSlide) -> some View {
        GeometryReader { space in
            let most = typing ? space.size.height * 0.45 : space.size.height - (model.canEdit ? 150 : 40)
            let wide = max(120, min(space.size.width - 24, most * deck.ratio))
            VStack(spacing: 12) {
                DeckEditSurface(model: model, deck: deck, slide: slide, width: wide) { typing = true } pick: { pickingPhoto = true }
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
                    .overlay { if adding { ProgressView().padding(14).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12)) } }
                if model.canEdit { panel(slide) }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 12)
            .contentShape(Rectangle())
            .onTapGesture { model.selected = nil; typing = false }
        }
    }

    // MARK: What's selected

    @ViewBuilder private func panel(_ slide: DeckSlide) -> some View {
        VStack(spacing: 10) {
            if let element = model.element {
                if element.kind == "text" {
                    TextField("Text", text: Binding(get: { model.element?.text ?? "" }, set: { text in model.changeElement(together: true) { $0.text = String(text.prefix(4000)) } }), axis: .vertical)
                        .lineLimit(2...5)
                        .focused($typing)
                        .padding(.horizontal, 12).padding(.vertical, 9)
                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .onAppear { model.begin() }
                        .onChange(of: typing) { _, on in if on { model.begin() } }
                        .id(element.id)
                }
                ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 6) { tools(element) }.padding(.horizontal, 2) }
            } else {
                Button { writingNotes = true } label: {
                    Label(slide.notes?.nonEmpty ?? "Add notes", systemImage: "text.alignleft").font(.cFootnote).lineLimit(3)
                        .foregroundStyle(slide.notes?.nonEmpty == nil ? .secondary : .primary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Notes")
            }
        }
        .padding(.horizontal, 12)
    }

    @ViewBuilder private func tools(_ element: DeckElement) -> some View {
        if element.kind == "text" {
            tool("Smaller", "textformat.size.smaller") { model.changeElement { $0.size = max(8, ($0.size ?? 28) - ($0.size ?? 28 > 40 ? 6 : 3)) } }
            tool("Bigger", "textformat.size.larger") { model.changeElement { $0.size = min(200, ($0.size ?? 28) + ($0.size ?? 28 >= 40 ? 6 : 3)) } }
            tool("Bold", "bold", on: element.bold == true) { model.changeElement { $0.bold = $0.bold == true ? nil : true } }
            tool("Italic", "italic", on: element.italic == true) { model.changeElement { $0.italic = $0.italic == true ? nil : true } }
            tool("Bullets", "list.bullet", on: element.bullets == true) { model.changeElement { $0.bullets = $0.bullets == true ? nil : true } }
            tool("Align", element.align == "center" ? "text.aligncenter" : element.align == "right" ? "text.alignright" : "text.alignleft") {
                model.changeElement { $0.align = $0.align == "center" ? "right" : $0.align == "right" ? "left" : "center" }
            }
            colors(element.color) { hex in model.changeElement { $0.color = hex } }
        }
        if element.kind == "shape" { colors(element.fill) { hex in model.changeElement { $0.fill = hex } } }
        if element.kind == "image" {
            tool("Change picture", "photo") { pickingPhoto = true }
            tool(element.fit == "contain" ? "Fill the frame" : "Show all of it", element.fit == "contain" ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left") { model.changeElement { $0.fit = $0.fit == "contain" ? "cover" : "contain" } }
        }
        tool("To front", "square.3.layers.3d.top.filled") { model.arrange(front: true) }
        tool("To back", "square.3.layers.3d.bottom.filled") { model.arrange(front: false) }
        tool("Duplicate", "plus.square.on.square") { model.duplicateElement() }
        tool("Delete", "trash", tint: .red) { typing = false; model.deleteElement() }
    }

    private func tool(_ label: String, _ symbol: String, on: Bool = false, tint: Color = .primary, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Image(systemName: symbol).foregroundStyle(tint).frame(width: 42, height: 38)
                .background(on ? Color.clusterAccent.opacity(0.28) : Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func colors(_ current: String?, _ pick: @escaping (String?) -> Void) -> some View {
        ColorMenu(current: current, theme: model.deck.map { [$0.theme.text, $0.theme.accent, $0.theme.background] } ?? [], pick: pick)
    }

    // MARK: Slides

    private func strip(_ deck: DeckDocument, axis: Axis.Set) -> some View {
        ScrollViewReader { proxy in
            ScrollView(axis, showsIndicators: false) {
                let layout = axis == .vertical ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
                layout {
                    ForEach(Array(deck.slides.enumerated()), id: \.element.id) { index, slide in thumbnail(deck, slide, index, axis == .vertical ? 132 : 104) }
                    if model.canEdit {
                        Menu { layouts { model.addSlide($0) } } label: {
                            Image(systemName: "plus").font(.system(size: 18, weight: .semibold)).frame(width: axis == .vertical ? 132 : 60, height: 58)
                                .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                        .accessibilityLabel("Add a slide")
                    }
                }
                .padding(10)
            }
            .onChange(of: model.slideId) { _, id in if let id { withAnimation { proxy.scrollTo(id) } } }
        }
    }

    private func thumbnail(_ deck: DeckDocument, _ slide: DeckSlide, _ index: Int, _ width: CGFloat) -> some View {
        let on = slide.id == model.slide?.id
        return Button { model.slideId = slide.id; model.selected = nil; typing = false } label: {
            VStack(spacing: 3) {
                DeckSlideView(slide: slide, deck: deck, width: width, media: model.url)
                    .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                    .opacity(slide.hidden == true ? 0.4 : 1)
                    .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(on ? Color.clusterAccent : Color.secondary.opacity(0.3), lineWidth: on ? 2.5 : 1))
                HStack(spacing: 3) { if slide.hidden == true { Image(systemName: "eye.slash") }; Text("\(index + 1)") }.font(.cCaption).foregroundStyle(on ? .primary : .secondary)
            }
        }
        .buttonStyle(.plain)
        .id(slide.id)
        .accessibilityLabel("Slide \(index + 1)")
        .accessibilityAddTraits(on ? .isSelected : [])
        .draggable(slide.id)
        .dropDestination(for: String.self) { ids, _ in
            guard model.canEdit, let id = ids.first, let from = deck.slides.firstIndex(where: { $0.id == id }) else { return false }
            // Dropped on one further along, it goes after that one.
            model.moveSlide(id, before: from < index ? (index + 1 < deck.slides.count ? deck.slides[index + 1].id : nil) : slide.id)
            return true
        }
        .contextMenu {
            if model.canEdit {
                Button("Duplicate", systemImage: "plus.square.on.square") { model.duplicateSlide(slide.id) }
                if index > 0 { Button("Move earlier", systemImage: "arrow.left") { model.shiftSlide(slide.id, by: -1) } }
                if index < deck.slides.count - 1 { Button("Move later", systemImage: "arrow.right") { model.shiftSlide(slide.id, by: 1) } }
                Button(slide.hidden == true ? "Show when presenting" : "Skip when presenting", systemImage: slide.hidden == true ? "eye" : "eye.slash") {
                    model.slideId = slide.id
                    model.changeSlide { $0.hidden = $0.hidden == true ? nil : true }
                }
                Button("Delete", systemImage: "trash", role: .destructive) { model.deleteSlide(slide.id) }
            }
        }
    }

    private func layouts(_ pick: @escaping (String) -> Void) -> some View {
        ForEach(DeckLook.all?.layouts ?? []) { layout in Button(layout.label) { pick(layout.id) } }
    }

    // MARK: Toolbar

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { typing = false; dismiss() } }
        ToolbarItem(placement: .principal) {
            Button { name = model.title; renaming = true } label: {
                VStack(spacing: 0) {
                    Text(model.title.nonEmpty ?? title).font(.cHeadline).lineLimit(1)
                    if model.status == .offline || model.status == .readOnly { Text(model.status == .offline ? "Offline, not saved yet" : "View only").font(.cCaption).foregroundStyle(.secondary) }
                }
            }
            .buttonStyle(.plain)
            .disabled(!model.canEdit)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if typing {
                Button("Done") { typing = false }
            } else {
                // Every editor: Undo in the bar, Redo first in More.
                if model.canEdit {
                    Button("Undo", systemImage: "arrow.uturn.backward") { model.undo() }.disabled(!model.canUndo)
                    Menu("Add", systemImage: "plus") {
                        Button("Title", systemImage: "textformat") { model.addText("title") }
                        Button("Text", systemImage: "text.alignleft") { model.addText("body") }
                        Button("Picture", systemImage: "photo") { model.selected = nil; pickingPhoto = true }
                        Menu("Shape", systemImage: "square.on.circle") {
                            ForEach([("rect", "Rectangle", "rectangle"), ("rounded", "Rounded", "rectangle.roundedtop"), ("ellipse", "Ellipse", "circle"), ("line", "Line", "minus")], id: \.0) { id, label, icon in Button(label, systemImage: icon) { model.addShape(id) } }
                        }
                    }
                }
                Menu("More", systemImage: "ellipsis.circle") {
                    Button("Present", systemImage: "play.fill") { Task { await model.save() }; presenting = true }.disabled(model.deck == nil)
                    if model.canEdit {
                        Button("Redo", systemImage: "arrow.uturn.forward") { model.redo() }.disabled(!model.canRedo)
                        Section {
                            Menu("Slide layout", systemImage: "rectangle.split.2x1") { layouts { model.apply(layout: $0) } }
                            Button("Look", systemImage: "paintpalette") { styling = true }
                        }
                    }
                    Button("Share link", systemImage: "link") { linking = true }
                }
            }
        }
    }
}

/// The slide with its elements to tap, drag and resize.
private struct DeckEditSurface: View {
    let model: DeckModel
    let deck: DeckDocument
    let slide: DeckSlide
    let width: CGFloat
    let type: () -> Void
    let pick: () -> Void
    @State private var start: CGRect?
    @State private var guides: [CGFloat?] = [nil, nil]

    private var height: CGFloat { width / deck.ratio }

    var body: some View {
        ZStack(alignment: .topLeading) {
            DeckSlideView(slide: slide, deck: deck, width: width, placeholders: model.canEdit, media: model.url)
            if model.canEdit {
                Color.clear.contentShape(Rectangle()).onTapGesture { model.selected = nil }
                ForEach(slide.elements) { target($0) }
                if let x = guides[0] { Rectangle().fill(Color.pink).frame(width: 1, height: height).offset(x: x / 100 * width) }
                if let y = guides[1] { Rectangle().fill(Color.pink).frame(width: width, height: 1).offset(y: y / 100 * height) }
                if let element = model.element { handle(element) }
            }
        }
        .frame(width: width, height: height)
        .coordinateSpace(.named("slide"))
    }

    private func target(_ element: DeckElement) -> some View {
        let on = element.id == model.selected
        // Thin lines still need something to tap.
        let box = CGSize(width: max(28, element.w / 100 * width), height: max(28, element.h / 100 * height))
        return Rectangle().fill(Color.clear)
            .frame(width: box.width, height: box.height)
            .contentShape(Rectangle())
            .overlay { if on { Rectangle().strokeBorder(Color.clusterAccent, lineWidth: 2) } }
            .offset(x: element.x / 100 * width - (box.width - element.w / 100 * width) / 2, y: element.y / 100 * height - (box.height - element.h / 100 * height) / 2)
            .onTapGesture {
                if on { if element.kind == "text" { type() } else if element.kind == "image" { pick() } }
                else { model.selected = element.id; if element.kind == "image" && element.mediaId == nil { pick() } }
            }
            .gesture(DragGesture(minimumDistance: 6, coordinateSpace: .named("slide")).onChanged { drag in
                if start == nil { model.selected = element.id; model.begin(); start = element.rect }
                guard let start else { return }
                let others = slide.elements.filter { $0.id != element.id }.map(\.rect)
                let x = snap(start.minX + drag.translation.width / width * 100, start.width, others.flatMap { [$0.minX, $0.midX, $0.maxX] })
                let y = snap(start.minY + drag.translation.height / height * 100, start.height, others.flatMap { [$0.minY, $0.midY, $0.maxY] })
                guides = [x.guide, y.guide]
                model.changeElement(element.id, together: true) { $0.x = x.value; $0.y = y.value }
            }.onEnded { _ in start = nil; guides = [nil, nil] })
            .accessibilityElement()
            .accessibilityLabel(element.kind == "text" ? element.text?.nonEmpty ?? "Empty text" : element.kind == "image" ? "Picture" : "Shape")
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    private func handle(_ element: DeckElement) -> some View {
        Circle().fill(.white).overlay(Circle().strokeBorder(Color.clusterAccent, lineWidth: 2.5)).frame(width: 18, height: 18)
            .padding(13).contentShape(Circle())
            .offset(x: (element.x + element.w) / 100 * width - 22, y: (element.y + element.h) / 100 * height - 22)
            .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .named("slide")).onChanged { drag in
                if start == nil { model.begin(); start = element.rect }
                guard let start else { return }
                let w = max(2, min(150, start.width + drag.translation.width / width * 100)), h = max(1, min(150, start.height + drag.translation.height / height * 100))
                // Pictures and circles keep their proportions.
                let even = element.kind == "image" || element.shape == "ellipse"
                model.changeElement(element.id, together: true) { $0.w = round(w); $0.h = round(even ? start.height * w / start.width : h) }
            }.onEnded { _ in start = nil })
            .accessibilityLabel("Resize")
    }

    private func round(_ value: CGFloat) -> Double { (Double(value) * 100).rounded() / 100 }

    /// Lines a box up with the slide's middle and edges, and with the other boxes.
    private func snap(_ value: CGFloat, _ size: CGFloat, _ others: [CGFloat]) -> (value: Double, guide: CGFloat?) {
        var best: (delta: CGFloat, guide: CGFloat)?
        for anchor in [0, size / 2, size] {
            for target in [0, 50, 100] + others {
                let delta = target - (value + anchor)
                if abs(delta) < 1.4, abs(delta) < abs(best?.delta ?? 99) { best = (delta, target) }
            }
        }
        return (round(value + (best?.delta ?? 0)), best?.guide)
    }
}

/// The theme, shape and movement of the whole deck.
private struct DeckStyleView: View {
    @Environment(\.dismiss) private var dismiss
    let model: DeckModel

    var body: some View {
        NavigationStack {
            Form {
                Section("Theme") {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 10)], spacing: 10) {
                        ForEach(DeckLook.all?.themes ?? []) { option in
                            let theme = option.theme, on = model.deck?.theme.id == theme.id
                            Button { model.change { $0.theme = theme } } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("Aa").font(.system(size: 20, weight: .bold)).foregroundStyle(Color(hex: theme.text) ?? .black)
                                    Capsule().fill(Color(hex: theme.accent) ?? .blue).frame(width: 26, height: 4)
                                    Text(option.label).font(.cCaption).foregroundStyle((Color(hex: theme.text) ?? .black).opacity(0.8))
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(10)
                                .background(Color(hex: theme.background) ?? .white, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(on ? Color.clusterAccent : Color.secondary.opacity(0.3), lineWidth: on ? 3 : 1))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(option.label)
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 4)
                }
                Section {
                    LabeledContent("This slide's background") { ColorMenu(current: model.slide?.background, theme: model.deck.map { [$0.theme.background, $0.theme.accent, $0.theme.text] } ?? []) { hex in model.changeSlide { $0.background = hex } } }
                    Picker("Shape", selection: Binding(get: { model.deck?.aspect ?? "16:9" }, set: { aspect in model.change { $0.aspect = aspect } })) {
                        Text("Wide (16:9)").tag("16:9")
                        Text("Standard (4:3)").tag("4:3")
                    }
                    Picker("Between slides", selection: Binding(get: { model.deck?.transition ?? "fade" }, set: { transition in model.change { $0.transition = transition } })) {
                        Text("Nothing").tag("none")
                        Text("Fade").tag("fade")
                        Text("Slide").tag("slide")
                    }
                }
            }
            .navigationTitle("Look")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Full screen, one slide at a time. Tap or swipe to move; notes and a timer when you want them.
struct DeckPresenter: View {
    @Environment(\.dismiss) private var dismiss
    let deck: DeckDocument
    let start: String?
    let media: (String) -> URL
    let left: (String) -> Void
    @State private var index = 0
    @State private var forward = true
    @State private var controls = true
    @State private var notes = false
    @State private var began = Date.now

    var body: some View {
        let slides = deck.shown, slide = slides[min(index, slides.count - 1)]
        GeometryReader { space in
            let most = notes ? space.size.height * 0.5 : space.size.height
            let wide = min(space.size.width, most * deck.ratio)
            VStack(spacing: 0) {
                DeckSlideView(slide: slide, deck: deck, width: wide, media: media)
                    .id(slide.id)
                    .transition(deck.transition == "none" ? .identity : deck.transition == "slide" ? .asymmetric(insertion: .move(edge: forward ? .trailing : .leading), removal: .move(edge: forward ? .leading : .trailing)) : .opacity)
                    .frame(maxWidth: .infinity, maxHeight: notes ? most : .infinity)
                if notes { speaker(slides, slide) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(SpatialTapGesture().onEnded { tap in
                if tap.location.y < 90 || tap.location.y > space.size.height - 90 { withAnimation { controls.toggle() } }
                else { go(tap.location.x < space.size.width * 0.25 ? -1 : 1) }
            })
            .simultaneousGesture(DragGesture(minimumDistance: 30).onEnded { drag in
                if drag.translation.height > 120, abs(drag.translation.width) < 80 { leave() }
                else if abs(drag.translation.width) > 50 { go(drag.translation.width < 0 ? 1 : -1) }
            })
        }
        .background(Color.black.ignoresSafeArea())
        .overlay(alignment: .top) { if controls { bar(slides.count) } }
        .statusBarHidden()
        .persistentSystemOverlays(.hidden)
        .preferredColorScheme(.dark)
        .onAppear {
            index = slides.firstIndex { $0.id == start } ?? 0
            UIApplication.shared.isIdleTimerDisabled = true
        }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        .task { try? await Task.sleep(for: .seconds(3)); withAnimation { controls = false } }
    }

    private func bar(_ count: Int) -> some View {
        HStack {
            Button { leave() } label: { Image(systemName: "xmark").frame(width: 30, height: 30) }.glassButton().buttonBorderShape(.circle).accessibilityLabel("Stop presenting")
            Spacer()
            Text("\(index + 1) of \(count)").font(.cFootnote).monospacedDigit()
            Spacer()
            Button { withAnimation { notes.toggle() } } label: { Image(systemName: notes ? "text.alignleft" : "text.bubble").frame(width: 30, height: 30) }.glassButton().buttonBorderShape(.circle).accessibilityLabel("Notes")
        }
        .padding()
    }

    private func speaker(_ slides: [DeckSlide], _ slide: DeckSlide) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(began, style: .timer).font(.cTitle).monospacedDigit()
                Spacer()
                if index + 1 < slides.count {
                    Text("Next").font(.cCaption).foregroundStyle(.secondary)
                    DeckSlideView(slide: slides[index + 1], deck: deck, width: 96, media: media).clipShape(RoundedRectangle(cornerRadius: 4))
                } else {
                    Text("Last slide").font(.cCaption).foregroundStyle(.secondary)
                }
            }
            ScrollView { Text(slide.notes?.nonEmpty ?? "No notes on this slide.").font(.cBody).foregroundStyle(slide.notes?.nonEmpty == nil ? .secondary : .primary).frame(maxWidth: .infinity, alignment: .leading) }
        }
        .padding()
        .background(Color(white: 0.1))
    }

    private func go(_ step: Int) {
        let next = index + step
        guard deck.shown.indices.contains(next) else { return }
        forward = step > 0
        withAnimation(deck.transition == "none" ? nil : .easeInOut(duration: 0.3)) { index = next }
        if controls { withAnimation { controls = false } }
    }
    private func leave() { let slides = deck.shown; left(slides[min(index, slides.count - 1)].id); dismiss() }
}
