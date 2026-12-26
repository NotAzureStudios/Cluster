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
                .onAppear {
                    AppDelegate.model = model
                    IntentBridge.openURL = { model.open(url: $0) }
                    IntentBridge.toggleClock = { try await model.toggleClock() }
                }
                .font(.cBody)
                .tint(.clusterAccent)
                // Widget, Live Activity, control and shortcut taps.
                .onOpenURL { model.open(url: $0) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.refreshBadges(); await model.heartbeat() } }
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
    // Each window has its own place: two can sit side by side on iPhone Duo and iPad.
    @State private var tab = "home"
    @State private var deepLink: DeepLink?

    var body: some View {
        VStack(spacing: 0) {
            OfflineBar()
            TabView(selection: $tab) {
                HomeView().tabItem { Label("Home", systemImage: "house") }.tag("home")
                TasksView().tabItem { Label("Tasks", systemImage: "checklist") }.tag("tasks")
                ProjectsView().tabItem { Label("Projects", systemImage: "folder") }.tag("projects")
                LibraryView().tabItem { Label("Library", systemImage: "books.vertical") }.tag("library")
                ChatView().tabItem { Label("Chat", systemImage: "bubble.left.and.bubble.right") }.tag("chat")
                    .badge(model.chatUnread + model.ticketsWaiting)
            }
        }
        .task { model.startSession() }
        // A link opens in the first window to take it.
        .onChange(of: model.tab, initial: true) { if let asked = model.tab { model.tab = nil; deepLink = nil; tab = asked } }
        .onChange(of: model.deepLink?.id, initial: true) { if let asked = model.deepLink { model.deepLink = nil; deepLink = asked } }
        .sheet(item: $deepLink) { link in
            NavigationStack {
                RouteView(route: link.route)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { deepLink = nil } } }
                    .clusterRoutes()
            }
        }
    }
}
