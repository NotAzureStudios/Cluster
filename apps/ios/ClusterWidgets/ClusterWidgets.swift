import ActivityKit
import SwiftUI
import WidgetKit

@main
struct ClusterWidgetBundle: WidgetBundle {
    var body: some Widget {
        UpNextWidget()
        TimerLiveActivity()
    }
}

struct UpNextEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
}

struct UpNextProvider: TimelineProvider {
    func placeholder(in context: Context) -> UpNextEntry { UpNextEntry(date: .now, snapshot: .sample) }

    func getSnapshot(in context: Context, completion: @escaping (UpNextEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(UpNextEntry(date: .now, snapshot: await WidgetSnapshot.load())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<UpNextEntry>) -> Void) {
        Task {
            let entry = UpNextEntry(date: .now, snapshot: await WidgetSnapshot.load())
            completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(20 * 60))))
        }
    }
}

struct UpNextWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "UpNext", provider: UpNextProvider()) { entry in
            UpNextEntryView(entry: entry)
                .containerBackground(for: .widget) { WidgetBackdrop() }
        }
        .configurationDisplayName("Up next")
        .description("Your open tasks, what's due and your next event.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

private struct UpNextEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: UpNextEntry
    var body: some View { UpNextWidgetView(snapshot: entry.snapshot, family: family) }
}

struct TimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimerAttributes.self) { context in
            TimerLockScreenView(title: context.attributes.title, project: context.attributes.project, startedAt: context.state.startedAt)
                .activityBackgroundTint(Color.black.opacity(0.35))
                .widgetURL(URL(string: "cluster://time"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label("Clocked in", systemImage: "timer").font(Brand.font(13, .bold)).foregroundStyle(Color.clusterAccent)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(timerInterval: context.state.startedAt...Date.distantFuture, countsDown: false)
                        .font(.system(size: 20, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 110)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(context.attributes.title).font(Brand.font(15, .bold)).lineLimit(1)
                        if let project = context.attributes.project { Text(project).font(.cCaption).foregroundStyle(.secondary) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(Color.clusterAccent)
            } compactTrailing: {
                Text(timerInterval: context.state.startedAt...Date.distantFuture, countsDown: false)
                    .monospacedDigit()
                    .frame(maxWidth: 56)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(Color.clusterAccent)
            }
            .widgetURL(URL(string: "cluster://time"))
            .keylineTint(Color.clusterAccent)
        }
    }
}
