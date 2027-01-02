import Charts
import SwiftUI

/// Connected YouTube channels.
struct ChannelsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader(load: { try await model.client.get("/api/youtube/overview", as: ChannelOverview.self) }) { overview, _ in
            List {
                if overview.channels.isEmpty { EmptyNote(text: "No channels connected. Connect one in Cluster on the web.") }
                ForEach(overview.channels) { channel in
                    RouteLink(value: Route.channel(id: channel.id, title: channel.name)) { ChannelRow(channel: channel) }
                }
            }
        }
        .navigationTitle("Channels")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct ChannelRow: View {
    let channel: YouTubeChannel

    var body: some View {
        HStack(spacing: 12) {
            Thumb(url: channel.thumbnailUrl, symbol: "play.rectangle.fill").frame(width: 44, height: 44).clipShape(Circle())
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(channel.name).font(.cBody)
                    if channel.isMain == true { Image(systemName: "star.fill").font(.system(size: 11)).foregroundStyle(Color.clusterAccent).accessibilityLabel("Main channel") }
                }
                Text([channel.internalName?.nonEmpty == nil ? channel.handle : channel.title, channel.subscriberCount.map { "\(Metric.short($0)) subscribers" }].compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if channel.status == "reauth" { Pill(text: "Reconnect", color: .orange) }
        }
    }
}

/// One channel's numbers for the last 7, 28 or 90 days, against the period before.
struct ChannelView: View {
    @Environment(AppModel.self) private var model
    let channelId: String
    let title: String

    @State private var days = 28
    @State private var metric = "views"
    @State private var linking: ChannelAnalytics.Video?
    @State private var syncing = false
    @State private var error: String?

    var body: some View {
        Loader(key: days, load: { try await model.client.get("/api/youtube/channels/\(channelId)/analytics?days=\(days)", as: ChannelAnalytics.self) }) { data, reload in
            List {
                if let warning = data.channel.lastError, data.channel.status == "reauth" {
                    Label(warning, systemImage: "exclamationmark.triangle.fill").font(.cFootnote).foregroundStyle(.orange)
                }
                Section {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 140))], spacing: 8) {
                        MetricTile(label: "Views", value: Metric.short(data.totals.current.views), change: Metric.change(data.totals.current.views, data.totals.previous.views))
                        MetricTile(label: "Watch hours", value: Metric.short(Int(data.totals.current.watchHours.rounded())), change: Metric.change(data.totals.current.watchHours, data.totals.previous.watchHours))
                        MetricTile(label: "Subscribers", value: Metric.signed(data.totals.current.subscribers), change: Metric.change(data.totals.current.subscribers, data.totals.previous.subscribers))
                        MetricTile(label: "Avg view", value: Metric.duration(data.totals.current.avgViewSeconds), change: Metric.change(data.totals.current.avgViewSeconds, data.totals.previous.avgViewSeconds))
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                } header: {
                    Picker("Period", selection: $days) {
                        Text("7 days").tag(7); Text("28 days").tag(28); Text("90 days").tag(90)
                    }
                    .pickerStyle(.segmented)
                    .textCase(nil)
                    .padding(.bottom, 4)
                }
                Section {
                    Picker("Metric", selection: $metric) {
                        Text("Views").tag("views"); Text("Watch time").tag("watch"); Text("Subscribers").tag("subscribers")
                    }
                    .pickerStyle(.menu)
                    Chart(data.series) { day in
                        let value = metric == "views" ? Double(day.views) : metric == "watch" ? Double(day.watchMinutes) / 60 : Double(day.subscribers)
                        AreaMark(x: .value("Day", day.date, unit: .day), y: .value(metricLabel, value))
                            .foregroundStyle(LinearGradient(colors: [Color.clusterAccent.opacity(0.35), Color.clusterAccent.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                            .interpolationMethod(.monotone)
                        LineMark(x: .value("Day", day.date, unit: .day), y: .value(metricLabel, value))
                            .foregroundStyle(Color.clusterAccent)
                            .interpolationMethod(.monotone)
                    }
                    .chartYAxis { AxisMarks(position: .leading) }
                    .frame(height: 180)
                    .accessibilityLabel("\(metricLabel) per day")
                }
                Section {
                    RouteLink(value: Route.channelComments(id: channelId)) { Label("Comments", systemImage: "bubble.left.and.bubble.right") }
                    RouteLink(value: Route.channelPlans(id: channelId)) { Label("Upload plan", systemImage: "calendar.badge.clock") }
                    RouteLink(value: Route.sponsors) { Label("Sponsors", systemImage: "dollarsign.circle") }
                }
                Section("Videos") {
                    if data.videos.isEmpty { EmptyNote(text: "No videos yet") }
                    ForEach(data.videos) { video in
                        RouteLink(value: Route.channelVideo(id: video.videoId, title: video.title)) { VideoRow(video: video) }
                            .contextMenu {
                                if let url = URL(string: "https://youtu.be/\(video.videoId)") {
                                    Link(destination: url) { Label("Open on YouTube", systemImage: "play.rectangle") }
                                }
                                Button("Link to project", systemImage: "folder") { linking = video }
                                if video.projectId != nil {
                                    Button("Unlink project", systemImage: "folder.badge.minus") { Task { await link(video, to: nil, reload) } }
                                }
                            }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await sync(reload) } } label: { Image(systemName: syncing ? "ellipsis" : "arrow.clockwise") }
                        .disabled(syncing)
                        .accessibilityLabel("Sync now")
                }
            }
            .sheet(item: $linking) { video in
                ProjectPicker(title: "Link \(video.title)") { project in try await linkThrowing(video, to: project.id); await reload() }
            }
        }
        .errorNotice($error)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var metricLabel: String { metric == "views" ? "Views" : metric == "watch" ? "Watch hours" : "Subscribers" }

    private func linkThrowing(_ video: ChannelAnalytics.Video, to project: String?) async throws {
        try await model.client.call("PATCH", "/api/youtube/videos/\(video.videoId)", ["projectId": project.map { $0 as Any } ?? NSNull()])
    }

    private func link(_ video: ChannelAnalytics.Video, to project: String?, _ reload: () async -> Void) async {
        do { try await linkThrowing(video, to: project); error = nil } catch { self.error = error.localizedDescription }
        await reload()
    }

    private func sync(_ reload: () async -> Void) async {
        syncing = true
        defer { syncing = false }
        do { try await model.client.call("POST", "/api/youtube/channels/\(channelId)/sync"); error = nil } catch { self.error = error.localizedDescription }
        await reload()
    }
}

/// A channel figure with its change against the period before.
private struct MetricTile: View {
    let label: String
    let value: String
    let change: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.cFootnote).foregroundStyle(.secondary).lineLimit(1)
            Text(value).font(.cFigure).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            if let change {
                Label(abs(change).formatted(.percent.precision(.fractionLength(0))), systemImage: change >= 0 ? "arrow.up.right" : "arrow.down.right")
                    .font(.cFootnote.weight(.semibold))
                    .foregroundStyle(change >= 0 ? .green : .red)
            } else {
                Text("No change").font(.cFootnote).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

private struct VideoRow: View {
    let video: ChannelAnalytics.Video

    var body: some View {
        HStack(spacing: 12) {
            Thumb(url: video.thumbnailUrl, symbol: "play.rectangle").frame(width: 96, height: 54).clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(video.title).font(.cBody).foregroundStyle(.primary).lineLimit(2)
                Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                if video.projectId != nil { Label("Linked to a project", systemImage: "folder").font(.cCaption).foregroundStyle(Color.clusterAccent) }
            }
        }
    }

    private var detail: String {
        [video.views.map { "\(Metric.short($0)) views" }, video.avgViewPercent28d.map { "\(Int($0))% watched" },
         video.publishedAt.map { Format.relative($0) }, video.privacyStatus == "public" ? nil : video.privacyStatus?.capitalized]
            .compactMap { $0 }.joined(separator: " · ")
    }
}

private struct Thumb: View {
    let url: String?
    let symbol: String
    var body: some View {
        if let url, let address = URL(string: url) {
            AsyncImage(url: address) { $0.resizable().scaledToFill() } placeholder: { placeholder }
        } else {
            placeholder
        }
    }
    private var placeholder: some View {
        ZStack { Color.red.opacity(0.14); Image(systemName: symbol).foregroundStyle(.red) }
    }
}

enum Metric {
    static func short(_ value: Int) -> String { value.formatted(.number.notation(.compactName).precision(.significantDigits(1...3))) }
    static func signed(_ value: Int) -> String { (value > 0 ? "+" : "") + short(value) }
    static func duration(_ seconds: Int) -> String { String(format: "%d:%02d", seconds / 60, seconds % 60) }
    /// Change against the previous period, or nil when there's nothing to compare.
    static func change<T: BinaryInteger>(_ now: T, _ before: T) -> Double? { change(Double(now), Double(before)) }
    static func change(_ now: Double, _ before: Double) -> Double? { before == 0 ? nil : (now - before) / abs(before) }
}
