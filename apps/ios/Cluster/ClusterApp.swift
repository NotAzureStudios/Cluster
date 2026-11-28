import SwiftUI

@main
struct ClusterApp: App {
    @State private var model = AppModel()

    init() { Brand.applyAppearance() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .font(.cBody)
                .tint(.clusterAccent)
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
    var body: some View {
        TabView {
            HomeView().tabItem { Label("Home", systemImage: "house") }
            TasksView().tabItem { Label("Tasks", systemImage: "checklist") }
            ProjectsView().tabItem { Label("Projects", systemImage: "folder") }
            LibraryView().tabItem { Label("Library", systemImage: "books.vertical") }
            ChatView().tabItem { Label("Chat", systemImage: "bubble.left.and.bubble.right") }
        }
        .minimizingTabBar()
    }
}
