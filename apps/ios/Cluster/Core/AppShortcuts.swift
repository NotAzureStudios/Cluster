import AppIntents

/// Siri phrases and the Shortcuts app's ready-made actions.
struct ClusterShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ToggleClockIntent(), phrases: ["Clock in with \(.applicationName)", "Clock out with \(.applicationName)", "Toggle my \(.applicationName) timer"],
                    shortTitle: "Clock In or Out", systemImageName: "timer")
        AppShortcut(intent: WhatsNextIntent(), phrases: ["What's next in \(.applicationName)", "What's due in \(.applicationName)"],
                    shortTitle: "What's Next", systemImageName: "checklist")
        AppShortcut(intent: CompleteTaskIntent(), phrases: ["Complete a task in \(.applicationName)", "Finish \(\.$task) in \(.applicationName)"],
                    shortTitle: "Complete Task", systemImageName: "checkmark.circle")
        AppShortcut(intent: SearchClusterIntent(), phrases: ["Search \(.applicationName)", "Find something in \(.applicationName)"],
                    shortTitle: "Search", systemImageName: "magnifyingglass")
        AppShortcut(intent: NewNoteIntent(), phrases: ["New \(.applicationName) note", "Write a note in \(.applicationName)"],
                    shortTitle: "New Note", systemImageName: "square.and.pencil")
        AppShortcut(intent: ScanLabelIntent(), phrases: ["Scan a label in \(.applicationName)", "Scan inventory in \(.applicationName)"],
                    shortTitle: "Scan Label", systemImageName: "qrcode.viewfinder")
        AppShortcut(intent: OpenInboxIntent(), phrases: ["Show my \(.applicationName) inbox", "Open \(.applicationName) notifications"],
                    shortTitle: "Inbox", systemImageName: "bell")
    }
}
