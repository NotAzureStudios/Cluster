import SwiftUI
import WidgetKit

@main
struct ClusterApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    init() { Brand.applyAppearance() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onAppear { AppDelegate.model = model }
                .font(.cBody)
                .tint(.clusterAccent)
                // Widget taps: cluster://tasks, cluster://time.
                .onOpenURL { url in
                    switch url.host {
                    case "tasks": model.tab = "tasks"
                    case "time": model.tab = "home"
                    default: break
                    }
                }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.refreshBadges() } }
            if phase == .background {
                model.shareSession()
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        switch model.phase {
        case .launching:
            ProgressView().task { await model.start() }
        case .connect:
            ConnectView()
        case .signIn:
            SignInView()
        case let .mfa(challenge):
            MFAView(challenge: challenge)
        case let .blocked(message):
            BlockedView(message: message)
        case .ready:
            MainTabView()
        }
    }
}

struct MainTabView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        TabView(selection: Bindable(model).tab) {
            HomeView().tabItem { Label("Home", systemImage: "house") }.tag("home")
            TasksView().tabItem { Label("Tasks", systemImage: "checklist") }.tag("tasks")
            ProjectsView().tabItem { Label("Projects", systemImage: "folder") }.tag("projects")
            LibraryView().tabItem { Label("Library", systemImage: "books.vertical") }.tag("library")
            ChatView().tabItem { Label("Chat", systemImage: "bubble.left.and.bubble.right") }.tag("chat")
                .badge(model.chatUnread + model.ticketsWaiting)
        }
        .minimizingTabBar()
        // One live connection for chat, tickets and notifications while signed in.
        .task { await model.runLive() }
        .task { await model.refreshBadges() }
        .task { await model.enablePush() }
        .sheet(item: Bindable(model).deepLink) { link in
            NavigationStack {
                RouteView(route: link.route)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { model.deepLink = nil } } }
                    .clusterRoutes()
            }
        }
    }
}
