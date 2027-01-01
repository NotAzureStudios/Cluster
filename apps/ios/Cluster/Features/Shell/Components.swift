import SwiftUI

/// Loads once, refreshes on pull, and shows a plain centered message on
/// failure. `content` gets a reload action for after a change.
///
/// A new `key` (a filter, a period, a search) loads again in place: what's
/// showing stays, dimmed, until the new result arrives, instead of the whole
/// screen going back to a spinner.
struct Loader<Value, Content: View>: View {
    var key: AnyHashable = 0
    let load: () async throws -> Value
    @ViewBuilder let content: (Value, @escaping () async -> Void) -> Content

    @State private var value: Value?
    @State private var error: String?
    @State private var loading: Task<Void, Never>?
    @State private var loadingKey: AnyHashable?
    @State private var switching = false
    @Environment(AppModel.self) private var model: AppModel?

    var body: some View {
        Group {
            if let value {
                content(value, reload)
                    .opacity(switching ? 0.5 : 1)
                    .animation(.easeOut(duration: 0.15), value: switching)
            } else if let error {
                ContentUnavailableView {
                    Label("Couldn't load", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(error)
                } actions: {
                    Button("Try again") { Task { await reload() } }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .clusterScreen()
        // One load per key, and only ever one at a time: a split view or tab bar
        // redrawing mid-load would otherwise cancel it and start over.
        .task(id: key) {
            if let loading, loadingKey == key { await loading.value; return }
            loading?.cancel()
            loadingKey = key
            if value == nil { error = nil }
            switching = value != nil
            let job = Task { await reload() }
            loading = job
            await job.value
            if loadingKey == key { loading = nil; switching = false }
        }
        .refreshable { await Task { await reload() }.value }
        .onChange(of: model?.cameBack) { Task { await reload() } }
    }

    private func reload() async {
        do {
            let loaded = try await load()
            try Task.checkCancellation()
            value = loaded
            error = nil
        } catch is CancellationError {
        } catch {
            // A request cut short by a newer key isn't a failure.
            if Task.isCancelled { return }
            if value == nil { self.error = error.localizedDescription }
        }
    }
}

/// Centered text for an empty list. No card, no illustration.
struct EmptyNote: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.cSubhead)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .multilineTextAlignment(.center)
            .listRowBackground(Color.clear)
    }
}

/// A small coloured tag: a status, a priority, a count. Never wraps.
struct Pill: View {
    let text: String
    var color: Color = .clusterAccent
    var body: some View {
        Text(text)
            .font(.cTag)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .foregroundStyle(color)
            .background(color.opacity(0.14), in: Capsule())
            .fixedSize()
    }
}

/// A tag that opens a menu: looks like a Pill, with a chevron and a
/// finger-sized height so it reads as something to tap.
struct MenuChip: View {
    let text: String
    var color: Color = .clusterAccent
    var body: some View {
        HStack(spacing: 4) {
            Text(text).lineLimit(1)
            Image(systemName: "chevron.down").font(.caption2.weight(.bold))
        }
        .font(.cFootnote.weight(.semibold))
        .foregroundStyle(color)
        .padding(.horizontal, 10)
        .frame(minHeight: 32)
        .background(color.opacity(0.14), in: Capsule())
        .contentShape(Capsule())
        .fixedSize()
    }
}

/// An unread count on a row. One look everywhere.
struct CountBadge: View {
    let count: Int
    var color: Color = .clusterAccent
    var body: some View {
        if count > 0 {
            Text(count > 99 ? "99+" : "\(count)")
                .font(.cTag)
                .monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 7)
                .frame(minWidth: 22, minHeight: 22)
                .background(color, in: Capsule())
                .fixedSize()
                .accessibilityLabel("\(count) unread")
        }
    }
}

/// A row's details, joined with dots. Wraps onto a second line instead of
/// cutting off, so nothing important is lost on a phone.
struct RowDetail: View {
    let parts: [String]
    var color: Color = .secondary
    init(_ parts: [String?], color: Color = .secondary) {
        self.parts = parts.compactMap { $0?.nonEmpty }
        self.color = color
    }
    var body: some View {
        if !parts.isEmpty {
            Text(parts.joined(separator: " · "))
                .font(.cSubhead)
                .foregroundStyle(color)
                .lineLimit(2)
        }
    }
}

/// A big number with a label, for the top of a screen. Plain surface:
/// glass is for controls, not content.
struct StatTile: View {
    let value: String
    let label: String
    var icon: String? = nil
    var tint: Color? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let icon {
                Image(systemName: icon).font(.subheadline.weight(.semibold)).foregroundStyle(tint ?? .secondary)
            }
            Text(value).font(.cFigure).monospacedDigit().foregroundStyle(tint ?? .primary)
                .contentTransition(.numericText()).lineLimit(1).minimumScaleFactor(0.6)
            Text(label).font(.cFootnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// A label and a value that may be long, like a branch or an address: the
/// value goes under the label instead of being cut off beside it.
struct StackedField: View {
    let label: String
    let value: String
    var monospaced = false
    init(_ label: String, value: String, monospaced: Bool = false) {
        self.label = label; self.value = value; self.monospaced = monospaced
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.cCaption).foregroundStyle(.secondary)
            Text(value).font(monospaced ? .cBody.monospaced() : .cBody).textSelection(.enabled)
        }
        .padding(.vertical, 1)
        .accessibilityElement(children: .combine)
    }
}

/// Lays its children out in rows, starting a new row when one is full:
/// reactions, tags, pictures. Nothing runs off the side of a phone.
struct FlowRow: Layout {
    var spacing: CGFloat = 6
    var alignment: HorizontalAlignment = .leading

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: min(width, proposal.width ?? width), height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews) {
            var x = alignment == .trailing ? bounds.maxX - row.width : bounds.minX
            for index in row.items {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var items: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(width: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows: [Row] = [Row()]
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let added = rows[rows.count - 1].items.isEmpty ? size.width : rows[rows.count - 1].width + spacing + size.width
            if added > width, !rows[rows.count - 1].items.isEmpty {
                rows.append(Row(items: [index], width: size.width, height: size.height))
            } else {
                rows[rows.count - 1].items.append(index)
                rows[rows.count - 1].width = added
                rows[rows.count - 1].height = max(rows[rows.count - 1].height, size.height)
            }
        }
        return rows
    }
}

/// A count with its label, several to a row: Open, Done, Overdue.
struct Counter: View {
    let value: String
    let label: String
    var color: Color = .primary
    init(_ value: String, _ label: String, color: Color = .primary) {
        self.value = value; self.label = label; self.color = color
    }
    var body: some View {
        VStack(spacing: 2) {
            Text(value).font(Brand.font(20, .bold, relativeTo: .title3)).monospacedDigit().foregroundStyle(color)
                .lineLimit(1).minimumScaleFactor(0.6)
            Text(label).font(.cFootnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// The title of a detail screen, shown once: big at the top, and in the bar
/// once it scrolls away. Use with `.navigationTitle(title)` and
/// `.navigationBarTitleDisplayMode(.inline)`.
struct DetailHeader<Accessory: View>: View {
    let title: String
    var subtitle: String? = nil
    @ViewBuilder var accessory: Accessory

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.cTitle).fixedSize(horizontal: false, vertical: true)
            if let subtitle = subtitle?.nonEmpty { Text(subtitle).font(.cSubhead).foregroundStyle(.secondary) }
            accessory
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 8, trailing: 4))
    }
}

extension DetailHeader where Accessory == EmptyView {
    init(title: String, subtitle: String? = nil) {
        self.init(title: title, subtitle: subtitle) { EmptyView() }
    }
}

/// A short message that slides up from the bottom and goes away by itself:
/// the result of an action, shown where the person is looking.
struct Notice: Equatable, Identifiable {
    let id = UUID()
    let text: String
    var isError = false
    static func error(_ text: String) -> Notice { Notice(text: text, isError: true) }
}

private struct NoticeOverlay: ViewModifier {
    @Binding var notice: Notice?

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let notice {
                HStack(spacing: 8) {
                    Image(systemName: notice.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                        .foregroundStyle(notice.isError ? Color.orange : Color.green)
                    Text(notice.text).font(.cSubhead).lineLimit(3)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .clusterGlass(in: Capsule())
                .padding(.horizontal, 20)
                .padding(.bottom, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .onTapGesture { self.notice = nil }
                .task(id: notice.id) {
                    try? await Task.sleep(for: .seconds(notice.isError ? 5 : 2.5))
                    if self.notice?.id == notice.id { withAnimation { self.notice = nil } }
                }
                .accessibilityAddTraits(.isStaticText)
            }
        }
        .animation(.snappy, value: notice)
        .onChange(of: notice) { _, new in
            if let new { UIAccessibility.post(notification: .announcement, argument: new.text) }
        }
    }
}

/// Shows a screen's error or result text as a notice, then clears it.
private struct TextNotice: ViewModifier {
    @Binding var text: String?
    let isError: Bool
    @State private var notice: Notice?

    func body(content: Content) -> some View {
        content
            .notice($notice)
            .onChange(of: text, initial: true) { _, new in
                if let new = new?.nonEmpty { notice = Notice(text: new, isError: isError) } else { notice = nil }
            }
            .onChange(of: notice) { _, new in if new == nil, text != nil { text = nil } }
    }
}

extension View {
    /// Shows `notice` floating above the bottom of this view for a moment.
    func notice(_ notice: Binding<Notice?>) -> some View { modifier(NoticeOverlay(notice: notice)) }

    /// A screen's `error` text, shown where the person is looking instead of
    /// as a row at the top of the list.
    func errorNotice(_ text: Binding<String?>) -> some View { modifier(TextNotice(text: text, isError: true)) }

    /// The same for a short result, like "Backed up".
    func infoNotice(_ text: Binding<String?>) -> some View { modifier(TextNotice(text: text, isError: false)) }
}

struct Avatar: View {
    @Environment(AppModel.self) private var model
    let name: String
    let url: String?
    var accent: String? = nil
    var size: CGFloat = 32

    var body: some View {
        Group {
            if let url, let api = model.api {
                AsyncImage(url: api.url(for: url)) { image in
                    image.resizable().scaledToFill()
                } placeholder: { initials }
            } else {
                initials
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .accessibilityHidden(true)
    }

    /// Every avatar in Cluster is a rounded square, corners at 26% of its size.
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: size * 0.26, style: .continuous) }

    private var initials: some View {
        let letters = name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined()
        return ZStack {
            shape.fill((Color(hex: accent) ?? .clusterAccent).opacity(0.22))
            Text(letters.uppercased()).font(Brand.font(size * 0.38, .bold)).foregroundStyle(Color(hex: accent) ?? .clusterAccent)
        }
    }
}

/// A one-line text field with a send button, pinned above the keyboard.
struct Composer: View {
    let placeholder: String
    /// A ticket's chat: offers the answers the studio saved.
    var repliesFor: String?
    let send: (String) async throws -> Void
    @State private var text = ""
    @State private var choosing = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let error { Text(error).font(.cCaption).foregroundStyle(.red).padding(.horizontal, 8) }
            GlassGroup(spacing: 10) {
                HStack(alignment: .bottom, spacing: 8) {
                    if repliesFor != nil {
                        Button { choosing = true } label: { Image(systemName: "star").font(.system(size: 17, weight: .bold)).frame(width: 30, height: 30) }
                            .glassButton()
                            .buttonBorderShape(.circle)
                            .accessibilityLabel("Saved replies")
                    }
                    TextField(placeholder, text: $text, axis: .vertical)
                        .font(.cBody)
                        .lineLimit(1...5)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .clusterGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: true)
                    Button {
                        submit()
                    } label: {
                        Image(systemName: busy ? "ellipsis" : "arrow.up")
                            .font(.system(size: 17, weight: .bold))
                            .frame(width: 30, height: 30)
                    }
                    .glassButton(prominent: true)
                    .buttonBorderShape(.circle)
                    .disabled(text.nonEmpty == nil || busy)
                    .accessibilityLabel("Send")
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .sheet(isPresented: $choosing) { SavedRepliesSheet(conversationId: repliesFor ?? "", draft: text) { answer in text = [text.nonEmpty, answer].compactMap { $0 }.joined(separator: "\n\n") } }
    }

    private func submit() {
        guard let value = text.nonEmpty, !busy else { return }
        if repliesFor != nil, let gap = SavedReply.unfilled(value) { error = "Fill in \(gap) first."; return }
        busy = true
        error = nil
        Task {
            do {
                try await send(value)
                text = ""
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }
}

enum Route: Hashable {
    case project(id: String, name: String)
    case board(id: String, name: String)
    case card(id: String)
    case announcements
    case tickets
    case ticket(id: String)
    case conversation(id: String, title: String)
    /// A chat opened at one of its messages.
    case chatMessage(conversation: String, title: String, id: String)
    case notifications
    case folder(id: String, title: String)
    case libraryItem(id: String)
    case people
    case person(id: String)
    case contacts
    case contact(id: String)
    case forms
    case form(key: String)
    case packets
    case packet(id: String, title: String)
    case search
    case channels
    case channel(id: String, title: String)
    case inventory
    case asset(id: String)
    case inventoryApprovals
    case time
    case calendarEvent(id: String)
    case approvals
    case approval(id: String)
    case policies
    case policy(id: String)
    case onboarding(id: String)
    case myRecords
    case record(id: String)
    case downloads
    case formReviews
    case formResponse(formId: String, responseId: String)
    case channelComments(id: String)
    case channelVideo(id: String, title: String)
    case channelPlans(id: String)
    case channelPlan(projectId: String, name: String)
    case sponsors
    case sponsor(id: String, name: String)
    case userAdmin
    case server
    case sessions
    case reviews(projectId: String)
    case reviewAsset(id: String, title: String)
    case timeline(projectId: String?)
    case projectFiles(id: String)
    case story(projectId: String, name: String)
    case scripts(projectId: String, name: String)
    case projectTickets(id: String)
    case projectWhiteboards(id: String)
    case whiteboard(id: String, name: String)
    case builds(projectId: String)
    case build(projectId: String, id: String)
    case qaSessions(projectId: String)
    case qaSession(projectId: String, id: String)
    case releases(projectId: String)
    case release(projectId: String, id: String)
    case codeReviews
    case projectCodeReviews(id: String)
    case sourceReview(projectId: String, id: String)
    case projectHealth(id: String)
    case trends
    case calendarOccurrence(id: String, startsAt: Date)
    case planningSessions(projectId: String)
    case qaPlans(projectId: String)

    /// Screens with a composer or a canvas of their own: the tab bar steps aside on a phone.
    var hidesTabBar: Bool {
        switch self {
        case .conversation, .chatMessage, .ticket, .card, .reviewAsset, .whiteboard: true
        default: false
        }
    }

    /// Where something sent in a chat message opens, if the app can open it.
    static func object(_ object: ChatObject) -> Route? {
        switch object.kind {
        case "project": .project(id: object.id, name: object.title)
        case "board": .board(id: object.id, name: object.title)
        case "card": .card(id: object.id)
        case "user": .person(id: object.id)
        case "contact": .contact(id: object.id)
        case "library": .libraryItem(id: object.id)
        case "packet": .packet(id: object.id, title: object.title)
        case "ticket": .ticket(id: object.id)
        case "whiteboard": .whiteboard(id: object.id, name: object.title)
        case "event": .calendarEvent(id: object.id)
        default: nil
        }
    }
}

/// The screen for a route: pushed inside a tab, or shown from a notification.
struct RouteView: View {
    let route: Route
    var body: some View {
            switch route {
            case let .story(projectId, name): StoryView(projectId: projectId, name: name)
            case let .scripts(projectId, name): ScriptsView(projectId: projectId, name: name)
            case let .project(id, name): ProjectDetailView(projectId: id, name: name)
            case let .board(id, name): BoardView(boardId: id, name: name)
            case let .card(id): CardDetailView(cardId: id)
            case .announcements: AnnouncementsView()
            case .tickets: TicketsView()
            case let .ticket(id): TicketDetailView(ticketId: id)
            case let .conversation(id, title): ConversationView(conversationId: id, title: title)
            case let .chatMessage(conversation, title, id): ConversationView(conversationId: conversation, title: title, target: id)
            case .notifications: NotificationsView()
            case let .folder(id, title): LibraryFolderView(folderId: id, title: title)
            case let .libraryItem(id): LibraryItemView(itemId: id)
            case .people: PeopleView()
            case let .person(id): ProfileView(userId: id)
            case .contacts: ContactsView()
            case let .contact(id): ContactDetailView(contactId: id)
            case .forms: FormsView()
            case let .form(key): FormRunnerView(key: key)
            case .packets: PacketsView()
            case let .packet(id, title): PacketView(packetId: id, title: title)
            case .search: SearchView()
            case .channels: ChannelsView()
            case let .channel(id, title): ChannelView(channelId: id, title: title)
            case .inventory: InventoryView()
            case let .asset(id): AssetView(assetID: id)
            case .inventoryApprovals: InventoryApprovalsView()
            case .time: TimeView()
            case let .calendarEvent(id): CalendarEventView(eventId: id)
            case .approvals: ApprovalsView()
            case let .approval(id): ApprovalDetailView(approvalId: id)
            case .policies: PoliciesView()
            case let .policy(id): PoliciesView(policyId: id)
            case let .onboarding(id): OnboardingView(assignmentId: id)
            case .myRecords: MyRecordsView()
            case let .record(id): RecordDetailView(recordId: id)
            case .downloads: DownloadsView()
            case .formReviews: FormReviewsView()
            case let .formResponse(formId, responseId): FormResponseView(formId: formId, responseId: responseId)
            case let .channelComments(id): ChannelCommentsView(channelId: id)
            case let .channelVideo(id, title): ChannelVideoView(videoId: id, title: title)
            case let .channelPlans(id): ChannelPlansView(channelId: id)
            case let .channelPlan(projectId, name): ChannelPlanView(projectId: projectId, name: name)
            case .sponsors: SponsorsView()
            case let .sponsor(id, name): SponsorView(sponsorId: id, name: name)
            case .userAdmin: UserAdminView()
            case .server: ServerView()
            case .sessions: SessionsView()
            case let .reviews(projectId): ProjectReviewsView(projectId: projectId)
            case let .reviewAsset(id, title): ReviewAssetView(assetId: id, title: title)
            case let .timeline(projectId): StudioTimelineView(projectId: projectId)
            case let .projectFiles(id): ProjectFilesView(projectId: id)
            case let .projectTickets(id): ProjectTicketsView(projectId: id)
            case let .projectWhiteboards(id): ProjectWhiteboardsView(projectId: id)
            case let .whiteboard(id, name): WhiteboardEditor(whiteboardId: id, name: name)
            case let .builds(projectId): BuildsView(projectId: projectId)
            case let .build(projectId, id): BuildDetailView(projectId: projectId, buildId: id)
            case let .qaSessions(projectId): QaSessionsView(projectId: projectId)
            case let .qaSession(projectId, id): QaSessionView(projectId: projectId, sessionId: id)
            case let .releases(projectId): ReleasesView(projectId: projectId)
            case let .release(projectId, id): ReleaseView(projectId: projectId, releaseId: id)
            case .codeReviews: CodeReviewsView()
            case let .projectCodeReviews(id): ProjectCodeReviewsView(projectId: id)
            case let .sourceReview(projectId, id): SourceReviewView(projectId: projectId, reviewId: id)
            case let .projectHealth(id): ProjectHealthView(projectId: id)
            case .trends: StudioTrendsView()
            case let .calendarOccurrence(id, startsAt): CalendarEventView(eventId: id, occurrence: startsAt)
            case let .planningSessions(projectId): PlanningSessionsView(projectId: projectId)
            case let .qaPlans(projectId): QaPlansView(projectId: projectId)
            }
    }
}

extension View {
    func clusterRoutes() -> some View {
        navigationDestination(for: Route.self) { RouteView(route: $0).environment(\.closeDetail) {} }
            .environment(\.openRoute, nil)
    }
}
