import SwiftUI

struct TaskGroup: Identifiable {
    let title: String
    let cards: [AssignedCard]
    var id: String { title }

    /// Overdue, Today, This week, Later, No date, then Done.
    static func group(_ cards: [AssignedCard], now: Date = .now, calendar: Calendar = .current) -> [TaskGroup] {
        let today = calendar.startOfDay(for: now)
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: today)!
        let week = calendar.date(byAdding: .day, value: 7, to: today)!
        var buckets: [String: [AssignedCard]] = [:]
        for card in cards {
            let key: String
            if card.done == true { key = "Done" }
            else if let due = card.dueDate {
                key = due < today ? "Overdue" : due < tomorrow ? "Today" : due < week ? "This week" : "Later"
            } else { key = "No date" }
            buckets[key, default: []].append(card)
        }
        return ["Overdue", "Today", "This week", "Later", "No date", "Done"].compactMap { title in
            guard let items = buckets[title] else { return nil }
            let sorted = items.sorted { ($0.dueDate ?? .distantFuture, $0.title) < ($1.dueDate ?? .distantFuture, $1.title) }
            return TaskGroup(title: title, cards: sorted)
        }
    }
}

struct TasksView: View {
    @Environment(AppModel.self) private var model
    @State private var showDone = false

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/team/assignments?scope=mine", as: [Assignment].self).flatMap(\.cards) }) { cards, _ in
                let groups = TaskGroup.group(showDone ? cards : cards.filter { $0.done != true })
                List {
                    if groups.isEmpty { EmptyNote(text: "You're all caught up") }
                    ForEach(groups) { group in
                        Section(group.title) {
                            ForEach(group.cards) { card in
                                NavigationLink(value: Route.card(id: card.id)) { TaskRow(card: card) }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Tasks")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Toggle("Show done", isOn: $showDone)
                    } label: {
                        Image(systemName: "line.3.horizontal.decrease.circle")
                    }
                }
            }
            .clusterRoutes()
        }
    }
}
