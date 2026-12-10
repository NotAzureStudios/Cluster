# Cluster for iOS

A native SwiftUI app (iOS 17+, Liquid Glass on iOS 26) for Cluster. It signs in to your studio's
server with the same session, CSRF and 2FA rules as the web app.

- **Home**: Home banners, unread announcements, today's schedule, your next tasks.
- **Scan**: point the camera at an inventory label to see who has it, check it in, or check it out to yourself.
- **Tasks**: everything assigned to you, grouped by when it's due.
- **Projects**: progress, boards, cards. Move cards, tick checklists, comment.
- **Chat**: announcements (acknowledge, post if you manage them), direct messages and named groups (replies, reactions, photos and videos, things shared from Cluster, read receipts, typing, mute), and player/client tickets.
- **Contacts** (in Chat): shared and private contacts, import from and save to the iPhone's Contacts.
- **Me**: profile, server, sign out.

## Run it

1. Open `apps/ios/Cluster.xcodeproj` in Xcode 26 or later (Liquid Glass needs the iOS 26 SDK; the app still runs on iOS 17+).
2. Select the **Cluster** target › Signing & Capabilities › choose your team.
3. Pick your iPhone or a simulator and Run.

New Swift files dropped into `Cluster/` are picked up automatically; the
project uses folder-synced groups, so there is no file list to maintain.

The **iOS app** workflow builds the app and runs `ClusterTests` on a
Simulator for every change under `apps/ios`.

Comfortaa is bundled under the SIL Open Font License (`Resources/Fonts`).
