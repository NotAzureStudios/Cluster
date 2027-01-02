import Foundation

// Only the fields the app shows. Unknown fields are ignored and anything the
// server may leave out is optional, so new server releases don't break it.

struct Person: Decodable, Hashable, Identifiable {
    let id: String
    let username: String?
    let displayName: String?
    let preferredName: String?
    let avatarUrl: String?
    let personalAccentColor: String?

    var name: String { preferredName?.nonEmpty ?? displayName?.nonEmpty ?? username ?? "Someone" }
}

struct User: Decodable, Identifiable {
    let id: String
    let username: String
    let displayName: String?
    let preferredName: String?
    let avatarUrl: String?
    let personalAccentColor: String?
    let title: String?
    let department: String?
    let pronouns: String?
    let accountType: String?
    let status: String?
    let statusMessage: String?
    let nextAuthStep: String?
    let profileBanner: String?
    let profileBio: String?
    let pinConfigured: Bool?
    let isAdmin: Bool?

    var name: String { preferredName?.nonEmpty ?? displayName?.nonEmpty ?? username }
}

struct MeResponse: Decodable { let user: User }

struct LoginResponse: Decodable {
    let user: User?
    let nextStep: String?
    let mfaRequired: Bool?
    let challenge: String?
    let recoveryAvailable: Bool?
    let minimumFactorStrength: String?
    let passkeyAvailable: Bool?
    let passkeyPublicKey: PasskeyRequest?
}

/// The server's WebAuthn request for a passkey sign-in.
struct PasskeyRequest: Decodable, Equatable {
    let challenge: String
    let rpId: String?
    let allowCredentials: [Allowed]?
    struct Allowed: Decodable, Equatable { let id: String }
}

// MARK: Home and Chat

struct Banner: Decodable, Identifiable {
    let id: String
    let title: String
    let body: String
    let priority: String
    let publishedAt: Date?
    let bannerEndsAt: Date?
}

struct BannerList: Decodable { let banners: [Banner] }

struct Announcement: Decodable, Identifiable {
    struct Author: Decodable { let id: String; let name: String; let avatarUrl: String? }
    struct Reach: Decodable { let delivered: Int; let read: Int; let acknowledged: Int }

    let id: String
    let title: String
    let body: String
    let priority: String
    let requiresAcknowledgement: Bool
    let publishedAt: Date?
    let author: Author?
    let deliveryId: String?
    let read: Bool
    let acknowledgedAt: Date?
    let homeBanner: Bool?
    let bannerActive: Bool?
    let reach: Reach?

    var needsAcknowledgement: Bool { requiresAcknowledgement && deliveryId != nil && acknowledgedAt == nil }
}

struct AnnouncementFeed: Decodable {
    let manager: Bool
    let announcements: [Announcement]

    var unread: [Announcement] { announcements.filter { $0.deliveryId != nil && !$0.read } }
}

/// A picture or video sent with a chat message or a ticket.
struct MediaAttachment: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let type: String
    let size: Int64?
    let url: String
    var isVideo: Bool { type.hasPrefix("video/") }
    var isPicture: Bool { type.hasPrefix("image/") }
}

// MARK: Tickets

struct TicketRow: Decodable, Identifiable, Hashable {
    struct Ref: Decodable, Hashable { let id: String; let name: String? }
    let id: String
    let code: String
    let audience: String
    let kind: String
    let priority: String?
    let title: String
    let status: String
    let contactName: String?
    let lastActivityAt: Date?
    let awaitingStudio: Bool
    let preview: String?
    let attachments: Int?
    let assignee: Ref?
    let team: Ref?
    let department: Ref?
    let project: Ref?
    var number: Int? = nil
    var statusLabel: String? = nil
    var tone: String? = nil
    var done: Bool? = nil
    /// "public", "held" (waits for the studio) or "private".
    var visibility: String? = nil
    var votes: Int? = nil

    var active: Bool { done != true }
}

struct TicketList: Decodable { let manager: Bool?; let tickets: [TicketRow] }

/// Tickets nobody has picked up, plus mine waiting on a reply.
struct TicketSummary: Decodable { let unclaimed: Int; let waiting: Int; let total: Int; var held: Int? = nil }

struct TicketDetail: Decodable, Identifiable {
    struct Message: Decodable, Identifiable {
        let id: String
        let authorKind: String
        let author: String?
        let body: String
        let createdAt: Date?
        /// Only the studio reads it.
        var note: Bool? = nil
        var attachments: [MediaAttachment]? = nil
        var files: [WaitingFile]? = nil
        var fromStudio: Bool { authorKind == "studio" }
    }
    struct Status: Decodable, Hashable, Identifiable { let id: String; let label: String }
    struct Card: Decodable, Hashable { let id: String; let title: String; let list: String? }
    struct Linked: Decodable, Hashable, Identifiable { let id: String; let code: String; let title: String }
    struct Event: Decodable, Identifiable {
        let id: String; let type: String; let at: Date?; let by: String?; let label: String?; let to: String?

        var line: String {
            switch type {
            case "created": "Sent"
            case "status": label ?? "Status changed"
            case "handed": to.map { "To \($0)" } ?? "Let go"
            case "kind": "Now \(to?.lowercased() ?? "another type")"
            case "shown": "Shown publicly"
            case "hidden": "Hidden"
            default: type.capitalized
            }
        }
    }
    let id: String
    let code: String
    let audience: String
    let kind: String
    let priority: String?
    let title: String
    let status: String
    let contactName: String?
    let contactEmail: String?
    let projectId: String?
    let cardId: String?
    let assigneeUserId: String?
    let createdAt: Date?
    let messages: [Message]
    var statusLabel: String? = nil
    var statuses: [Status]? = nil
    var visibility: String? = nil
    var heldReason: String? = nil
    var publicTitle: String? = nil
    var votes: Int? = nil
    var version: String? = nil
    var platform: String? = nil
    var stage: String? = nil
    var card: Card? = nil
    var assignee: TicketRow.Ref? = nil
    var team: TicketRow.Ref? = nil
    var department: TicketRow.Ref? = nil
    var project: TicketRow.Ref? = nil
    var history: [Event]? = nil
    var publicBody: String? = nil
    var fixedIn: String? = nil
    var submissionId: String? = nil
    var hasSender: Bool? = nil
    var duplicateOf: Linked? = nil
    var duplicates: [Linked]? = nil
    var conversationId: String? = nil
    /// People who get an email when it moves.
    var followers: Int? = nil

    /// Bugs and ideas: the kinds players can see and vote on.
    var listed: Bool { kind == "bug" || kind == "idea" }
    var holder: String? { assignee?.name ?? team?.name ?? department?.name }
}

/// A file that isn't there yet: on its way, being checked, or refused.
struct WaitingFile: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let state: String
    let note: String?
    var line: String { state == "blocked" ? "\(name): \(note ?? "refused")" : state == "checking" ? "Checking \(name)" : "Uploading \(name)" }
}

/// Where a ticket can go.
struct TicketRoutes: Decodable {
    struct Place: Decodable, Identifiable { let id: String; let name: String }
    let people: [Place]
    let teams: [Place]
    let departments: [Place]
}

enum TicketPriority: String, CaseIterable, Identifiable {
    case low, normal, high, urgent
    var id: String { rawValue }
    var label: String { rawValue.capitalized }
}

// MARK: Work

struct AssignedCard: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    let priority: String?
    let dueDate: Date?
    let boardId: String?
    let projectId: String?
    let boardName: String?
    let projectName: String?
    let isTicket: Bool?
    let done: Bool?
}

struct ScheduledItem: Decodable, Identifiable {
    let id: String
    let title: String
    let startsAt: Date
    let endsAt: Date?
    let projectName: String?
}

struct Assignment: Decodable {
    let cards: [AssignedCard]
    let calendarEvents: [ScheduledItem]?
    let scheduleBlocks: [ScheduledItem]?
}

// MARK: Projects and boards

struct Project: Decodable, Identifiable, Hashable {
    struct BoardSummary: Decodable, Identifiable, Hashable { let id: String; let name: String }
    let id: String
    let name: String
    let description: String?
    let color: String?
    let status: String?
    let projectType: String?
    let clientName: String?
    let targetDate: Date?
    let archived: Bool?
    let boards: [BoardSummary]?
    let channelId: String?
}

struct ProjectOverview: Decodable {
    struct Counts: Decodable { let total: Int; let open: Int; let completed: Int; let overdue: Int; let urgent: Int; let blocked: Int }
    struct Activity: Decodable, Identifiable {
        struct Actor: Decodable { let displayName: String?; let username: String? }
        let id: String
        let title: String?
        let message: String?
        let createdAt: Date?
        let user: Actor?
    }
    let progress: Int
    let cards: Counts
    let activity: [Activity]
}

struct Board: Decodable, Identifiable {
    let id: String
    let name: String
    let projectId: String?
    let lists: [BoardList]

    var openLists: [BoardList] { lists.filter { $0.archived != true }.sorted { ($0.position ?? 0) < ($1.position ?? 0) } }
}

struct BoardList: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    let isDone: Bool?
    let position: Double?
    let archived: Bool?
    let cards: [CardSummary]?

    var openCards: [CardSummary] { (cards ?? []).filter { $0.archived != true }.sorted { ($0.position ?? 0) < ($1.position ?? 0) } }
}

struct CardSummary: Decodable, Identifiable, Hashable {
    let id: String
    let listId: String
    let title: String
    let priority: String?
    let dueDate: Date?
    let labels: [String]?
    let position: Double?
    let archived: Bool?
    let revision: Int?
    let assignee: Person?
    let workItemKind: String?
}

struct CardDetail: Decodable, Identifiable, Hashable {
    struct ListRef: Decodable, Hashable { let id: String; let title: String; let boardId: String; let isDone: Bool? }
    struct ChecklistItem: Decodable, Identifiable, Hashable { let id: String; let text: String; let completed: Bool }
    struct Comment: Decodable, Identifiable, Hashable { let id: String; let body: String; let createdAt: Date?; let user: Person? }

    let id: String
    let listId: String
    let title: String
    let description: String?
    let priority: String?
    let dueDate: Date?
    let labels: [String]?
    let revision: Int?
    let assignee: Person?
    let list: ListRef?
    let checklistItems: [ChecklistItem]?
    let comments: [Comment]?
}

// MARK: Notifications

struct NotificationItem: Decodable, Identifiable {
    let id: String
    /// What it's about when it isn't a card or project: "chat_conversation", "portal_request"…
    let entityType: String?
    let entityId: String?
    let title: String
    let message: String?
    let category: String?
    let priority: String?
    let read: Bool
    let createdAt: Date?
    let projectId: String?
    let projectName: String?
    let cardId: String?
    let actor: String?
    let requiresAction: Bool?
    let acknowledgedAt: Date?
    let tool: String?
    var group: String? = nil
    var signal: String? = nil
    /// The thing it's about, as it appears in the title.
    var subject: String? = nil
    /// What they wrote.
    var quote: String? = nil
    var person: NotificationPerson? = nil
    var actions: [NotificationAction]? = nil
    /// Older ones folded into this one.
    var stack: [NotificationStacked]? = nil
    var snoozedUntil: Date? = nil

    var ids: [String] { [id] + (stack ?? []).map(\.id) }
    var waiting: Bool { requiresAction == true && acknowledgedAt == nil }
}

struct NotificationPerson: Decodable { let id: String; let name: String; let avatarUrl: String? }
struct NotificationStacked: Decodable, Identifiable { let id: String; let message: String?; let createdAt: Date? }

/// Something to do without opening it: a request this app sends as the signed-in person.
struct NotificationAction: Decodable, Identifiable {
    struct Input: Decodable { let field: String; let placeholder: String; let min: Int? }
    let id: String
    let label: String
    let tone: String?
    let menu: Bool?
    let method: String
    let path: String
    let body: [String: AnyCodable]?
    let input: Input?
    let finishes: Bool?
}

/// The list as this person likes it: sections, layout, and how many are waiting.
struct NotificationFeed: Decodable {
    struct Section: Decodable, Identifiable { let key: String; let label: String; var items: [NotificationItem]; var id: String { key } }
    struct Layout: Decodable { let style: String; let order: String; let quotes: Bool }
    let layout: Layout
    let pausedUntil: Date?
    let sections: [Section]
}

/// Any JSON value, kept as Foundation objects so it can be sent back unchanged.
struct AnyCodable: Decodable, @unchecked Sendable {
    let value: Any
    init(_ value: Any) { self.value = value }
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { value = NSNull() }
        else if let bool = try? container.decode(Bool.self) { value = bool }
        else if let number = try? container.decode(Double.self) { value = number }
        else if let text = try? container.decode(String.self) { value = text }
        else if let list = try? container.decode([AnyCodable].self) { value = list.map(\.value) }
        else { value = try container.decode([String: AnyCodable].self).mapValues(\.value) }
    }
}

struct NotificationPage: Decodable {
    struct Summary: Decodable { let unread: Int }
    let items: [NotificationItem]
    let hasMore: Bool?
    let nextCursor: String?
    let summary: Summary?
}

struct NotificationSummary: Decodable { let summary: NotificationPage.Summary }

// MARK: Library

struct LibraryItem: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    let type: String
    let mimeType: String?
    let mimeGroup: String?
    let previewKind: String?
    let `extension`: String?
    let sizeBytes: Int64?
    let fileUrl: String?
    let externalUrl: String?
    let childCount: Int?
    let updatedAt: Date?
    let snippet: String?
    let owner: Person?
    let revision: Int?
    let folderColor: String?
    let folderIcon: String?
    /// The board, whiteboard or form this stands for.
    var originRef: String? = nil
    /// In picture search results: the moment of a video that matched.
    var matchSeconds: Double? = nil

    var isFolder: Bool { type == "folder" }
    var fileName: String {
        guard let ext = self.extension, !ext.isEmpty, !title.lowercased().hasSuffix("." + ext.lowercased()) else { return title }
        return "\(title).\(ext)"
    }
}

struct LibraryPage: Decodable {
    struct Pagination: Decodable { let cursor: String?; let hasMore: Bool }
    let items: [LibraryItem]
    let pagination: Pagination?
}

struct LibraryNote: Decodable { let id: String; let title: String; let body: String? }

// MARK: People

struct Profile: Decodable, Identifiable, Hashable {
    struct Link: Decodable, Hashable { let label: String?; let url: String }
    struct Activity: Decodable, Hashable, Identifiable { let id: String; let title: String?; let message: String?; let createdAt: Date? }

    let id: String
    let username: String
    let displayName: String?
    let preferredName: String?
    let avatarUrl: String?
    let personalAccentColor: String?
    let title: String?
    let department: String?
    let teamName: String?
    let pronouns: String?
    let accountType: String?
    let status: String?
    let statusMessage: String?
    let profileBio: String?
    let profileBanner: String?
    let profileWebsite: String?
    let profileLinks: [Link]?
    let email: String?
    let phoneNumber: String?
    let timezone: String?
    let joinedAt: Date?
    let archived: Bool?
    let recentActivity: [Activity]?

    var name: String { preferredName?.nonEmpty ?? displayName?.nonEmpty ?? username }
    var role: String { [title, department ?? teamName, pronouns].compactMap { $0?.nonEmpty }.joined(separator: " · ") }
}

// MARK: Calendar

struct CalendarEvent: Decodable, Identifiable {
    struct ProjectRef: Decodable { let id: String; let name: String }
    let id: String
    let title: String
    let startsAt: Date
    let endsAt: Date?
    let allDay: Bool?
    let color: String?
    let location: String?
    let project: ProjectRef?
    /// For one date of a repeating event: when that date was planned to start.
    var occurrenceStartsAt: Date? = nil
}

struct UpcomingWork: Decodable {
    struct DueCard: Decodable, Identifiable {
        struct Ref: Decodable { let id: String; let name: String? }
        let id: String
        let title: String
        let dueDate: Date?
        let priority: String?
        let project: Ref?
    }
    let dueCards: [DueCard]
}

// MARK: Time tracking

struct TimeEntry: Decodable, Identifiable, Equatable {
    struct Ref: Decodable, Equatable { let id: String; let name: String? }
    struct CardRef: Decodable, Equatable { let id: String; let title: String? }
    let id: String
    let title: String?
    let startedAt: Date
    let endedAt: Date?
    let project: Ref?
    let card: CardRef?
    // Older servers leave these out.
    let category: String?
    let breaks: [TimeBreak]?
    let activeBreak: TimeBreak?
    let breakMinutes: Int?
    let computedDurationMinutes: Int?
}

/// A break inside a shift. The running one has no end.
struct TimeBreak: Decodable, Identifiable, Equatable {
    let id: String
    let type: String?
    let startedAt: Date
    let endedAt: Date?
    let computedDurationMinutes: Int?
}

struct ActiveTime: Decodable { let active: TimeEntry? }

// MARK: Chat

struct ChatPerson: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let avatarUrl: String?
    /// A client or contractor: their conversations are plain text.
    let external: Bool?
}

struct ChatConversation: Decodable, Identifiable, Hashable {
    struct Settings: Decodable, Hashable {
        /// nil follows the person's Chat setting.
        let readReceipts: Bool?
        let typing: Bool?
        let mutedUntil: Date?
    }
    let id: String
    let kind: String
    let title: String
    let color: String?
    let named: Bool?
    let people: [ChatPerson]
    let basic: Bool
    let lastMessageAt: Date?
    let unread: Int
    let priority: Bool?
    let settings: Settings?
    let preview: String?
    /// The project, team or department this is the chat of.
    var space: Space? = nil
    /// The ticket this is the conversation of, with someone outside.
    var ticket: Ticket? = nil
    var member: Bool? = nil
    var count: Int? = nil

    struct Space: Decodable, Hashable { let kind: String; let id: String }
    struct Ticket: Decodable, Hashable { let id: String; let code: String; let kind: String; let statusLabel: String; let done: Bool; let assigneeUserId: String?; let assignee: String? }
    /// More than two people, whatever brought them together.
    var isGroup: Bool { kind != "direct" }
    /// A group someone made, with a name of its own.
    var isNamedGroup: Bool { kind == "group" }
    var muted: Bool { (settings?.mutedUntil ?? .distantPast) > .now }
}

struct ChatConversationList: Decodable { let conversations: [ChatConversation] }

/// Something from Cluster sent in a message: a project, board, card, person, contact…
struct ChatObject: Decodable, Hashable {
    let kind: String
    let id: String
    let title: String
    let detail: String
    let projectId: String?
    let avatarUrl: String?
    /// How it stands right now, for cards, tickets, videos and builds.
    var live: Live? = nil
    struct Live: Decodable, Hashable { let state: String; let tone: String }
    var key: String { "\(kind):\(id)" }
}

struct ChatMessage: Decodable, Identifiable, Hashable {
    struct Reply: Decodable, Hashable { let id: String; let author: String; let body: String; let deleted: Bool }
    struct Reaction: Decodable, Hashable { let emoji: String; let count: Int; let mine: Bool; let names: [String] }

    let id: String
    let conversationId: String
    let createdAt: Date
    let editedAt: Date?
    let priority: String?
    let deleted: Bool
    let body: String
    let author: ChatPerson
    let replyTo: Reply?
    let reactions: [Reaction]
    let attachments: [MediaAttachment]
    let objects: [ChatObject]
    let pendingAttachments: Int?
    /// "message", "note" (only the studio), "poll", "checkin" or "event".
    var kind: String? = nil
    var threadId: String? = nil
    var thread: Thread? = nil
    var poll: Poll? = nil
    var pinned: Bool? = nil
    var decided: Date? = nil
    var files: [WaitingFile]? = nil

    struct Thread: Decodable, Hashable { let count: Int }
    struct Poll: Decodable, Hashable {
        struct Option: Decodable, Hashable { let label: String; let count: Int; let mine: Bool }
        let options: [Option]
        let closed: Bool
        let voters: Int
        var multiple: Bool? = nil
    }
    var isEvent: Bool { kind == "event" }
    var isNote: Bool { kind == "note" }

    var important: Bool { priority == "high" && !deleted }
    /// Written without a connection, not sent yet.
    var isWaiting: Bool { id.hasPrefix("waiting-") }
}

struct ChatThread: Decodable {
    struct Seen: Decodable, Hashable { let id: String; let name: String; let avatarUrl: String?; let lastReadAt: Date? }
    let basic: Bool
    let seen: [Seen]
    let messages: [ChatMessage]
    let more: Bool
    var kind: String? = nil
    var member: Bool? = nil
    var visiting: Bool? = nil
    var note: String? = nil
    /// Where the person had read up to before opening it.
    var lastReadAt: Date? = nil
    /// There's more after these, when they're the ones around an older message.
    var newer: Bool? = nil
}

/// A question asked on set days: 0 is Sunday, the time is in `tz`.
struct ChatCheckIn: Codable, Hashable {
    var question: String
    var days: [Int]
    var time: String
    var tz: String

    var line: String {
        let names = Calendar.current.shortWeekdaySymbols
        return "\(days.count == 7 ? "Every day" : days.filter { (0...6).contains($0) }.map { names[$0] }.joined(separator: ", ")) at \(time)"
    }
}

/// What's around a chat: who's in it, what was kept, its files and what it does by itself.
struct ChatDetails: Decodable {
    struct Note: Decodable, Hashable { let text: String; let by: String?; let at: Date? }
    struct File: Decodable, Identifiable, Hashable { let id: String; let name: String; let type: String; let size: Int64?; let url: String; let messageId: String; let at: Date?; let by: String? }
    struct Scheduled: Decodable, Identifiable, Hashable { let id: String; let body: String; let sendAt: Date; let error: String? }
    struct Discord: Decodable, Hashable { let id: String; let name: String?; let error: String? }
    let id: String
    let kind: String
    let canManage: Bool
    let canRemove: Bool
    let people: [ChatPerson]
    let note: Note?
    let pins: [ChatMessage]
    let decisions: [ChatMessage]
    let files: [File]
    let scheduled: [Scheduled]
    let space: ChatConversation.Space?
    let expireDays: Int?
    let updates: [String]?
    let checkIn: ChatCheckIn?
    let discord: Discord?

    /// Decisions first, then what was only pinned.
    var kept: [ChatMessage] { decisions + pins.filter { pin in !decisions.contains { $0.id == pin.id } } }
}

struct ChatCatchUp: Decodable {
    struct Item: Decodable, Identifiable, Hashable { let id: String; let threadId: String?; let author: ChatPerson; let at: Date; let text: String }
    struct Talker: Decodable, Identifiable, Hashable { let id: String; let name: String; let avatarUrl: String?; let count: Int }
    struct File: Decodable, Identifiable, Hashable { let id: String; let name: String; let messageId: String }
    let total: Int
    let people: [Talker]
    let forYou: [Item]
    let decisions: [Item]
    let questions: [Item]
    let polls: [Item]
    let files: [File]
    let updates: [Item]
    let links: [String]
}

/// A message found by searching.
struct ChatFound: Decodable, Identifiable, Hashable {
    let id: String
    let conversationId: String
    let conversation: String?
    let threadId: String?
    let author: ChatPerson
    let createdAt: Date
    let text: String
}

struct ChatReminder: Decodable, Identifiable, Hashable { let id: String; let at: Date; let messageId: String; let conversationId: String; let author: String; let text: String }

/// Boards someone can add a card to.
struct ChatBoards: Decodable {
    struct List: Decodable, Identifiable, Hashable { let id: String; let title: String; let isDone: Bool? }
    struct Board: Decodable, Identifiable, Hashable { let id: String; let name: String; let lists: [List] }
    struct Project: Decodable, Identifiable, Hashable { let id: String; let name: String; let color: String?; let boards: [Board] }
    let projects: [Project]
}

struct ChatSent: Decodable {
    struct Upload: Decodable { let id: String; let name: String }
    let message: ChatMessage
    let uploads: [Upload]
}

struct ChatSummary: Decodable { let messages: Int; let announcements: Int; let total: Int }

struct ChatPeople: Decodable {
    struct Entry: Decodable, Identifiable, Hashable {
        let id: String
        let name: String
        let avatarUrl: String?
        let username: String?
        /// "client" or "contractor"; nil for studio members.
        let type: String?
    }
    let people: [Entry]
}

/// One event from the live stream about chat.
struct ChatLiveEvent: Decodable {
    /// "message", "updated", "typing", "seen", "read", "conversation" or "outside".
    let kind: String
    let message: ChatMessage?
    let conversationId: String?
    let person: ChatPerson?
    let at: Date?

    var conversation: String? { conversationId ?? message?.conversationId }
}

// MARK: Contacts

struct ContactEntry: Codable, Hashable {
    var label: String
    var value: String
}

/// Someone outside the studio: private to whoever added them, or shared with the studio.
struct Contact: Decodable, Identifiable, Hashable {
    struct Owner: Decodable, Hashable { let id: String; let name: String }
    let id: String
    let name: String
    let company: String
    let role: String
    let emails: [ContactEntry]
    let phones: [ContactEntry]
    let website: String
    let address: String
    /// YYYY-MM-DD, or --MM-DD without a year.
    let birthday: String
    let notes: String
    let shared: Bool
    let owner: Owner
    let mine: Bool
    let canEdit: Bool
    let canDelete: Bool

    var subtitle: String { [role, company].filter { !$0.isEmpty }.joined(separator: " · ") }
}

struct ContactList: Decodable { let sharing: Bool; let contacts: [Contact] }
struct ContactResponse: Decodable { let contact: Contact }

// MARK: Forms

/// One answer as the server stores it: text, a number, a yes/no or a list of options.
enum FormValue: Codable, Hashable {
    case text(String), number(Double), flag(Bool), list([String])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(Bool.self) { self = .flag(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .text(value) }
        else { self = .list(try container.decode([String].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .text(value): try container.encode(value)
        case let .number(value): try container.encode(value)
        case let .flag(value): try container.encode(value)
        case let .list(value): try container.encode(value)
        }
    }

    var json: Any {
        switch self {
        case let .text(value): value
        case let .number(value): value
        case let .flag(value): value
        case let .list(value): value
        }
    }

    var isPresent: Bool {
        switch self {
        case let .text(value): value.nonEmpty != nil
        case let .list(value): !value.isEmpty
        case .number, .flag: true
        }
    }
}

struct FormField: Decodable, Identifiable, Hashable {
    struct Condition: Decodable, Hashable { let fieldId: String; let equals: FormValue }
    let id: String
    let label: String
    let description: String?
    let type: String
    let required: Bool?
    let options: [String]?
    let visibleWhen: Condition?
}

struct FormVersion: Decodable, Hashable {
    struct Schema: Decodable, Hashable { let fields: [FormField]? }
    struct Settings: Decodable, Hashable {
        let allowDrafts: Bool?
        let acceptingResponses: Bool?
        let confirmationMessage: String?
        let privacyNotice: String?
    }
    let id: String
    let schema: Schema?
    let settings: Settings?
    var fields: [FormField] { schema?.fields ?? [] }
}

struct FormInfo: Decodable, Hashable {
    let id: String
    let key: String
    let title: String
    let description: String?
}

struct AvailableForm: Decodable, Identifiable, Hashable {
    struct Submission: Decodable, Hashable { let id: String; let status: String; let submittedAt: Date? }
    struct DraftSummary: Decodable, Hashable { let updatedAt: Date?; let stale: Bool }
    let form: FormInfo
    let version: FormVersion
    let lastSubmission: Submission?
    let assigned: Bool
    let required: Bool
    let dueAt: Date?
    let dueState: String
    let savedDraft: DraftSummary?
    let canSubmit: Bool
    var id: String { form.id }
    /// Assigned and not yet answered: shows with your tasks.
    var isToDo: Bool { assigned && canSubmit && dueState != "completed" }
}

struct FormList: Decodable { let forms: [AvailableForm] }

struct FormDocument: Decodable {
    let id: String
    let key: String
    let title: String
    let description: String?
    let versions: [FormVersion]?
}

struct FormDraft: Decodable {
    struct Saved: Decodable { let formVersionId: String; let answers: [String: FormValue]; let revision: Int; let stale: Bool }
    let draft: Saved?
}

struct FormDraftSaved: Decodable { let revision: Int }

enum FormLogic {
    /// Mirrors the server: in field order, a field shows when it has no rule or
    /// an earlier visible field holds the value it waits for.
    static func visible(_ fields: [FormField], _ answers: [String: FormValue]) -> Set<String> {
        var shown = Set<String>()
        let types = Dictionary(fields.map { ($0.id, $0.type) }, uniquingKeysWith: { first, _ in first })
        for field in fields {
            guard let rule = field.visibleWhen else { shown.insert(field.id); continue }
            guard shown.contains(rule.fieldId) else { continue }
            var source = answers[rule.fieldId]
            if source == nil, ["checkbox", "acknowledgement"].contains(types[rule.fieldId] ?? "") { source = .flag(false) }
            let matches: Bool
            switch (rule.equals, source) {
            case let (.flag(want), .flag(have)?): matches = want == have
            case let (.text(want), .text(have)?): matches = want == have
            case let (.text(want), .list(have)?): matches = have.contains(want)
            default: matches = false
            }
            if matches { shown.insert(field.id) }
        }
        return shown
    }

    /// The first required field still empty, for a message before submitting.
    static func missing(_ fields: [FormField], _ answers: [String: FormValue]) -> FormField? {
        let shown = visible(fields, answers)
        return fields.first { field in
            guard shown.contains(field.id), field.required == true else { return false }
            if ["checkbox", "acknowledgement"].contains(field.type) { return answers[field.id] != .flag(true) }
            return !(answers[field.id]?.isPresent ?? false)
        }
    }

    /// Answers for visible fields only, as JSON.
    static func payload(_ fields: [FormField], _ answers: [String: FormValue]) -> [String: Any] {
        let shown = visible(fields, answers)
        return answers.filter { shown.contains($0.key) && $0.value.isPresent }.mapValues(\.json)
    }
}

// MARK: Packets

struct Packet: Decodable, Identifiable, Hashable {
    struct Cover: Decodable, Hashable { let color: String?; let itemId: String? }
    struct People: Decodable, Hashable { let done: Int; let total: Int }
    let id: String
    let title: String
    let description: String?
    let kind: String
    let cover: Cover?
    let live: Bool
    let partCount: Int
    let done: Int
    let finishedAt: Date?
    let openedAt: Date?
    /// Required of you and not finished.
    let needsMe: Bool
    let dueAt: Date?
    let canEdit: Bool
    let people: People?

    var isDone: Bool { finishedAt != nil }
}

struct PacketList: Decodable { let packets: [Packet]; let canCreate: Bool }

struct PacketPart: Decodable, Identifiable, Hashable {
    let id: String
    /// section, item, link or policy
    let kind: String
    let type: String
    let title: String
    let note: String?
    let url: String?
    let mimeType: String?
    let sizeBytes: Int64?
    let `extension`: String?
    let hasFile: Bool?
    var done: Bool?
    /// While editing: why it can't be published.
    let problem: String?

    var isSection: Bool { kind == "section" }
}

struct PacketChange: Decodable, Hashable { let kind: String; let type: String; let title: String }

struct PacketReading: Decodable {
    struct Front: Decodable {
        struct Cover: Decodable { let color: String?; let image: Bool }
        let id: String
        let title: String
        let description: String?
        let kind: String
        let cover: Cover
    }
    struct News: Decodable { let note: String; let changes: [PacketChange] }
    let packet: Front
    let canEdit: Bool
    let news: News?
    var parts: [PacketPart]
    let partId: String?
    var finishedAt: Date?
    let required: Bool
    let dueAt: Date?
}

struct PacketTicked: Decodable { let done: [String]; let finishedAt: Date? }

/// What one part shows, whichever kind it is.
struct PacketContent: Decodable {
    struct BoardList: Decodable, Identifiable {
        struct Card: Decodable, Identifiable { let id: String; let title: String; let done: Bool }
        let id: String
        let title: String
        let cards: [Card]
    }
    struct File: Decodable, Identifiable { let id: String; let title: String; let path: String; let originalName: String?; let mimeType: String?; let sizeBytes: Int64? }
    struct Policy: Decodable { let text: String; let mode: String; let accepted: Bool; let acceptedAt: Date? }
    struct FormPart: Decodable {
        struct Document: Decodable { struct Form: Decodable { let key: String; let title: String }; let form: Form }
        let document: Document?
        let submittedAt: Date?
    }
    let text: String?
    let board: [BoardList]?
    let files: [File]?
    let policy: Policy?
    let form: FormPart?
}

struct PacketTracking: Decodable {
    struct Person: Decodable, Identifiable {
        let id: String
        let name: String
        let avatarUrl: String?
        let asked: Bool
        let dueAt: Date?
        let done: [String]
        let finishedAt: Date?
        /// done, late, partway or waiting
        let state: String
    }
    let parts: [Part]
    let people: [Person]
    struct Part: Decodable { let id: String }
}

// MARK: Search

struct SearchResult: Decodable, Identifiable, Hashable {
    struct Resource: Decodable, Hashable { let kind: String; let id: String; let projectId: String? }
    let id: String
    let kind: String
    let title: String
    let detail: String?
    let projectId: String?
    let projectName: String?
    let avatarUrl: String?
    let resource: Resource?
}

struct SearchResults: Decodable { let results: [SearchResult] }

// MARK: Channels

struct YouTubeChannel: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    /// What the studio calls it.
    let internalName: String?
    let isMain: Bool?
    var name: String { internalName?.nonEmpty ?? title }
    let handle: String?
    let thumbnailUrl: String?
    let subscriberCount: Int?
    let videoCount: Int?
    let viewCount: Int?
    let status: String?
    let lastError: String?
    let lastSyncedAt: Date?
}

struct ChannelOverview: Decodable { let canManage: Bool?; let channels: [YouTubeChannel] }

struct ChannelAnalytics: Decodable {
    struct Totals: Decodable { let views: Int; let watchHours: Double; let subscribers: Int; let avgViewSeconds: Int; let likes: Int }
    struct Period: Decodable { let current: Totals; let previous: Totals }
    struct Day: Decodable, Identifiable { let day: String; let views: Int; let watchMinutes: Int; let subscribers: Int; var id: String { day }
        var date: Date { ClusterDate.parse(day) ?? .distantPast }
    }
    struct Video: Decodable, Identifiable, Hashable {
        let videoId: String
        let title: String
        let publishedAt: Date?
        let thumbnailUrl: String?
        let durationSeconds: Int?
        let privacyStatus: String?
        let views: Int?
        let likes: Int?
        let comments: Int?
        let views28d: Int?
        let avgViewPercent28d: Double?
        let subscribersGained28d: Int?
        let projectId: String?
        var id: String { videoId }
    }
    let channel: YouTubeChannel
    let days: Int
    let lastDay: String?
    let totals: Period
    let series: [Day]
    let videos: [Video]
}
