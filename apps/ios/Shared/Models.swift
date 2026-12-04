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

struct PortalRequestRow: Decodable, Identifiable {
    let id: String
    let code: String
    let audience: String
    let kind: String
    let title: String
    let status: String
    let contactName: String?
    let lastActivityAt: Date?
    let awaitingStudio: Bool
    let preview: String?
}

struct PortalRequestList: Decodable { let requests: [PortalRequestRow] }

struct PortalRequestDetail: Decodable, Identifiable {
    struct Message: Decodable, Identifiable {
        let id: String
        let authorKind: String
        let author: String?
        let body: String
        let createdAt: Date?
        var fromStudio: Bool { authorKind == "studio" }
    }
    let id: String
    let code: String
    let audience: String
    let kind: String
    let title: String
    let body: String
    let status: String
    let contactName: String?
    let contactEmail: String?
    let createdAt: Date?
    let messages: [Message]
}

enum RequestStatus: String, CaseIterable, Identifiable {
    case open, in_progress, waiting, resolved, closed
    var id: String { rawValue }
    var label: String {
        switch self {
        case .open: "Open"
        case .in_progress: "In progress"
        case .waiting: "Waiting"
        case .resolved: "Resolved"
        case .closed: "Closed"
        }
    }
    static func label(_ raw: String) -> String { RequestStatus(rawValue: raw)?.label ?? raw.capitalized }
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

struct Project: Decodable, Identifiable {
    struct BoardSummary: Decodable, Identifiable { let id: String; let name: String }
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
}

struct ActiveTime: Decodable { let active: TimeEntry? }
