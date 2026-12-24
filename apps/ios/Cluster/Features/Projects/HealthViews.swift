import Charts
import SwiftUI

// MARK: Project health

private struct HealthOverview: Decodable {
    struct Workflow: Decodable {
        struct Builds: Decodable { let total: Int; let failed: Int }
        struct Delivery: Decodable { let ready: Bool; let recommendedAction: String?; let blocked: Int?; let activeHold: Bool?; let channel: String?; let published: Bool? }
        struct QA: Decodable { let plans: Int?; let sessions: Int?; let attention: Int? }
        struct Relationships: Decodable { let total: Int?; let blockers: Int?; let critical: Int? }
        let builds: Builds?
        let delivery: Delivery?
        let qa: QA?
        let relationships: Relationships?
    }
    struct Time: Decodable { let loggedMinutes: Int? }
    let progress: Int
    let time: Time?
    let workflow: Workflow?
}

/// A planning record from the project's control center.
struct ControlRecord: Decodable, Identifiable {
    let id: String
    let kind: String
    let title: String
    let status: String
    let priority: String?
    let ownerId: String?
    let category: String?
    let dueDate: Date?
    let progress: Int?
    let probability: Double?
    let impact: Double?
    let payload: [String: JSONValue]?

    var closed: Bool { ["done", "completed", "resolved", "approved", "accepted", "closed", "published", "cancelled"].contains(status.lowercased()) }
    var overdue: Bool { !closed && (dueDate.map { $0 < .now } ?? false) }

    func number(_ key: String) -> Double? { payload?[key]?.number }
    func text(_ key: String) -> String? { payload?[key]?.string }
}

/// Any JSON value, for payloads whose shape varies.
enum JSONValue: Decodable {
    case string(String), number(Double), bool(Bool), null, other

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else { self = .other }
    }

    var number: Double? {
        switch self {
        case let .number(value): value
        case let .string(value): Double(value)
        default: nil
        }
    }
    var string: String? {
        switch self {
        case let .string(value): value
        case let .number(value): String(value)
        default: nil
        }
    }
}

private struct ControlCenter: Decodable { let records: [ControlRecord] }

/// Delivery, QA, budget, risks and who is carrying the work, read-only.
struct ProjectHealthView: View {
    @Environment(AppModel.self) private var model
    let projectId: String

    var body: some View {
        Loader(load: load) { loaded, _ in
            List {
                let flow = loaded.overview.workflow
                Section("Delivery") {
                    LabeledContent("Progress", value: "\(loaded.overview.progress)%")
                    if let delivery = flow?.delivery {
                        LabeledContent("Release") {
                            Pill(text: delivery.published == true ? "Published" : delivery.ready ? "Ready" : "Not ready",
                                 color: delivery.published == true || delivery.ready ? .green : .orange)
                        }
                        if let action = delivery.recommendedAction?.nonEmpty { Text(action).font(.cFootnote).foregroundStyle(.secondary) }
                        if delivery.activeHold == true { Label("On hold", systemImage: "pause.circle").foregroundStyle(.orange) }
                        if let blocked = delivery.blocked, blocked > 0 { LabeledContent("Checks blocking release", value: "\(blocked)") }
                    }
                    if let builds = flow?.builds { LabeledContent("Builds", value: builds.failed > 0 ? "\(builds.total), \(builds.failed) failed" : "\(builds.total)") }
                    if let qa = flow?.qa {
                        LabeledContent("QA sessions", value: "\(qa.sessions ?? 0)")
                        if let attention = qa.attention, attention > 0 { LabeledContent("QA needing attention", value: "\(attention)") }
                    }
                    if let blockers = flow?.relationships?.blockers, blockers > 0 { LabeledContent("Blocking links", value: "\(blockers)") }
                    if let minutes = loaded.overview.time?.loggedMinutes { LabeledContent("Hours logged", value: Hours.text(minutes)) }
                }
                let budgets = Self.budgets(loaded.records)
                if !budgets.isEmpty {
                    Section("Budget") {
                        ForEach(budgets, id: \.key) { row in
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text(row.category).font(.cBody)
                                    Spacer()
                                    let variance = row.forecast - row.planned
                                    Text(variance == 0 ? "On plan" : "\(variance > 0 ? "+" : "")\(Self.money(variance, row.currency))")
                                        .font(.cCaption).foregroundStyle(variance > 0 ? .red : .green)
                                }
                                Text("Planned \(Self.money(row.planned, row.currency)) · Spent \(Self.money(row.actual, row.currency)) · Forecast \(Self.money(row.forecast, row.currency))")
                                    .font(.cCaption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                let risks = loaded.records.filter { ["risk", "issue"].contains($0.kind) && !$0.closed }
                if !risks.isEmpty {
                    Section("Open risks and issues") {
                        ForEach(risks.prefix(12)) { record in
                            HStack {
                                Image(systemName: record.kind == "risk" ? "exclamationmark.triangle" : "ladybug").foregroundStyle(.orange).frame(width: 22)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(record.title).font(.cBody).lineLimit(2)
                                    Text([record.status.capitalized, record.ownerId.flatMap { loaded.people[$0]?.name }, record.dueDate.map { "Due \(Format.due($0))" }]
                                        .compactMap { $0 }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                let owners = Self.workload(loaded.records)
                if !owners.isEmpty {
                    Section("Workload") {
                        ForEach(owners, id: \.owner) { row in
                            HStack {
                                Text(loaded.people[row.owner]?.name ?? "Someone").font(.cBody)
                                Spacer()
                                Text("\(row.active) open · \(row.dueSoon) due this week" + (row.overdue > 0 ? " · \(row.overdue) late" : ""))
                                    .font(.cCaption).foregroundStyle(row.overdue > 0 ? .red : .secondary)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Project health")
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct Loaded { let overview: HealthOverview; let records: [ControlRecord]; let people: [String: Profile] }

    private func load() async throws -> Loaded {
        async let overview = model.client.get("/api/projects/\(projectId)/overview", as: HealthOverview.self)
        async let center = try? model.client.get("/api/projects/\(projectId)/control-center", as: ControlCenter.self)
        async let everyone = try? model.client.get("/api/users", as: [Profile].self)
        let (o, c, p) = try await (overview, center, everyone)
        return Loaded(overview: o, records: c?.records ?? [], people: Dictionary((p ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }))
    }

    private struct BudgetRow { let key: String; let category: String; let currency: String; var planned: Double; var actual: Double; var forecast: Double }

    private static func budgets(_ records: [ControlRecord]) -> [BudgetRow] {
        var rows: [String: BudgetRow] = [:]
        for record in records where record.kind == "budget" {
            let category = record.text("costCategory") ?? record.category ?? "General"
            let currency = (record.text("currency") ?? "USD").uppercased()
            let key = "\(currency):\(category)"
            var row = rows[key] ?? BudgetRow(key: key, category: category, currency: currency, planned: 0, actual: 0, forecast: 0)
            let actual = record.number("actual") ?? 0
            row.planned += record.number("planned") ?? 0
            row.actual += actual
            row.forecast += record.number("forecast") ?? actual
            rows[key] = row
        }
        return rows.values.sorted { $0.category < $1.category }
    }

    private struct LoadRow { let owner: String; let active: Int; let dueSoon: Int; let overdue: Int }

    private static func workload(_ records: [ControlRecord]) -> [LoadRow] {
        let counted = records.filter { !["saved_view", "automation", "status_report"].contains($0.kind) && !$0.closed }
        let week = Date.now.addingTimeInterval(7 * 86_400)
        return Dictionary(grouping: counted.filter { $0.ownerId != nil }) { $0.ownerId! }
            .map { owner, owned in
                LoadRow(owner: owner, active: owned.count, dueSoon: owned.filter { ($0.dueDate ?? .distantFuture) <= week }.count, overdue: owned.filter(\.overdue).count)
            }
            .sorted { ($0.overdue, $0.active) > ($1.overdue, $1.active) }
    }

    static func money(_ value: Double, _ currency: String) -> String {
        value.formatted(.currency(code: currency).precision(.fractionLength(0)))
    }
}

// MARK: Studio trends

private struct TrendLine: Decodable { let key: String; let label: String; let values: [Double] }
private struct WorkTrend: Decodable { let days: [String]; let lines: [TrendLine]; let total: Double; let previous: Double; let added: [Double]?; let addedTotal: Double?; let openNow: Double? }
private struct HoursTrend: Decodable { let days: [String]; let lines: [TrendLine]; let total: Double; let previous: Double; let canManage: Bool?; let scope: String? }
private struct TicketTrend: Decodable {
    struct Reply: Decodable { let median: Double?; let previous: Double?; let answered: Int? }
    let days: [String]; let lines: [TrendLine]; let total: Double; let previous: Double; let openNow: Double?; let reply: Reply?
}
private struct ServerReading: Decodable {
    struct Point: Decodable { let at: Double; let requestP95Ms: Double?; let databaseP95Ms: Double? }
    struct Runtime: Decodable { struct Requests: Decodable { let p95Ms: Double?; let errorRate: Double?; let total: Double? }; let requests: Requests? }
    let history: [Point]?
    let runtime: Runtime?
}

private struct DayValue: Identifiable { let id: String; let date: Date; let value: Double; let series: String }

/// Work finished, hours logged, tickets and, for admins, how fast the server answers.
struct StudioTrendsView: View {
    @Environment(AppModel.self) private var model
    @State private var days = "28"
    @State private var studioHours = false

    var body: some View {
        Loader(load: load) { loaded, _ in
            List {
                Section {
                    Picker("Period", selection: $days) {
                        Text("7 days").tag("7")
                        Text("28 days").tag("28")
                        Text("90 days").tag("90")
                    }
                    .pickerStyle(.segmented)
                }
                if let work = loaded.work {
                    Section("Work finished") {
                        headline(Self.count(work.total), work.previous, unit: "cards")
                        chart(Self.series(work.days, Self.sum(work.lines), "Finished") + Self.series(work.days, work.added ?? [], "Added"))
                        if let open = work.openNow { LabeledContent("Open now", value: Self.count(open)) }
                    }
                }
                if let hours = loaded.hours {
                    Section {
                        headline(Hours.text(Int(hours.total)), hours.previous, unit: nil)
                        chart(Self.series(hours.days, Self.sum(hours.lines).map { $0 / 60 }, "Hours"))
                        if hours.canManage == true { Toggle("Whole studio", isOn: $studioHours) }
                    } header: {
                        Text(hours.scope == "studio" ? "Hours logged by the studio" : "Hours you logged")
                    }
                }
                if let tickets = loaded.tickets {
                    Section("Tickets") {
                        headline(Self.count(tickets.total), tickets.previous, unit: "new")
                        chart(Self.series(tickets.days, Self.sum(tickets.lines), "Tickets"))
                        if let open = tickets.openNow { LabeledContent("Open now", value: Self.count(open)) }
                        if let median = tickets.reply?.median { LabeledContent("Typical first reply", value: Self.wait(median)) }
                    }
                }
                if let server = loaded.server, let points = server.history, points.count > 1 {
                    Section("Server speed") {
                        if let p95 = server.runtime?.requests?.p95Ms { LabeledContent("95% of requests within", value: Self.speed(p95)) }
                        Chart {
                            ForEach(Array(points.enumerated()), id: \.offset) { _, point in
                                if let ms = point.requestP95Ms {
                                    LineMark(x: .value("Time", Date(timeIntervalSince1970: point.at / 1000)), y: .value("ms", ms))
                                        .foregroundStyle(by: .value("Series", "Requests"))
                                }
                                if let ms = point.databaseP95Ms {
                                    LineMark(x: .value("Time", Date(timeIntervalSince1970: point.at / 1000)), y: .value("ms", ms))
                                        .foregroundStyle(by: .value("Series", "Database"))
                                }
                            }
                        }
                        .frame(height: 150)
                        if let rate = server.runtime?.requests?.errorRate { LabeledContent("Errors", value: "\((rate * 100).formatted(.number.precision(.fractionLength(1))))%") }
                    }
                }
                if loaded.work == nil && loaded.hours == nil && loaded.tickets == nil {
                    EmptyNote(text: "No trends to show")
                }
            }
        }
        .id("\(days)-\(studioHours)")
        .navigationTitle("Trends")
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct Loaded { let work: WorkTrend?; let hours: HoursTrend?; let tickets: TicketTrend?; let server: ServerReading? }

    private func load() async throws -> Loaded {
        let zone = TimeZone.current.identifier.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "UTC"
        let query = "days=\(days)&tz=\(zone)"
        let api = model.client
        let admin = model.user?.isAdmin == true
        async let work = try? api.get("/api/trends/work?\(query)", as: WorkTrend.self)
        async let hours = try? api.get("/api/time/trend?\(query)&scope=\(studioHours ? "studio" : "me")", as: HoursTrend.self)
        async let tickets = try? api.get("/api/studio/tickets/trend?\(query)", as: TicketTrend.self)
        async let server: ServerReading? = admin ? (try? api.get("/api/admin/operations/performance", as: ServerReading.self)) : nil
        return await Loaded(work: work, hours: hours, tickets: tickets, server: server)
    }

    private func headline(_ value: String, _ previous: Double, unit: String?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(value).font(Brand.font(22, .bold))
            if let unit { Text(unit).font(.cCaption).foregroundStyle(.secondary) }
            Spacer()
            Text("Before: \(previous.formatted(.number.precision(.fractionLength(0))))").font(.cCaption).foregroundStyle(.secondary)
        }
    }

    private func chart(_ values: [DayValue]) -> some View {
        Chart(values) { point in
            BarMark(x: .value("Day", point.date, unit: .day), y: .value("Count", point.value))
                .foregroundStyle(by: .value("Series", point.series))
                .position(by: .value("Series", point.series))
        }
        .frame(height: 140)
    }

    private static func sum(_ lines: [TrendLine]) -> [Double] {
        guard let first = lines.first else { return [] }
        return first.values.indices.map { index in lines.reduce(0) { $0 + ($1.values.indices.contains(index) ? $1.values[index] : 0) } }
    }

    private static func series(_ days: [String], _ values: [Double], _ name: String) -> [DayValue] {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.timeZone = .current
        return zip(days, values).enumerated().compactMap { index, pair in
            guard let date = formatter.date(from: String(pair.0.prefix(10))) else { return nil }
            return DayValue(id: "\(name)-\(index)", date: date, value: pair.1, series: name)
        }
    }

    private static func count(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0))) }
    private static func speed(_ ms: Double) -> String { ms >= 1000 ? "\((ms / 1000).formatted(.number.precision(.fractionLength(1)))) s" : "\(Int(ms.rounded())) ms" }
    private static func wait(_ minutes: Double) -> String {
        if minutes < 60 { return "\(max(1, Int(minutes.rounded()))) min" }
        if minutes < 2880 { return "\((minutes / 60).formatted(.number.precision(.fractionLength(1)))) h" }
        return "\((minutes / 1440).formatted(.number.precision(.fractionLength(1)))) days"
    }
}
