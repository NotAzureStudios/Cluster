# Cluster for iOS

A native SwiftUI app (iOS 17+, Liquid Glass on iOS 26) for Cluster. It signs in to your studio's
server with the same session, CSRF and 2FA rules as the web app.

- **Home**: Home banners, unread announcements, today's schedule, your next tasks, and search across Cluster.
- **Scan**: point the camera at an inventory label to open that item.
- **Tasks**: everything assigned to you, grouped by when it's due, and forms to fill in. **Calendar** lists the next two weeks and adds events and meetings.
- **Forms**: fill in assigned and available forms, with drafts that save as you type.
- **Projects**: progress, boards, cards. Move cards, tick checklists, comment. Admins start new projects. **Channels** shows YouTube numbers and videos.
- **Library**: browse, preview, upload (including to object storage), write notes live with others, new folders with colour and icon, rename, move, share and delete. **Packets** to read, download and acknowledge. **Inventory**: what's checked out to you, licence keys, and for admins every item, check in and out, and approvals.
- **Chat**: announcements (acknowledge, post if you manage them), direct messages and named groups (replies, reactions, photos and videos, things shared from Cluster, read receipts, typing, mute), and player/client tickets.
- **Contacts** (in Chat): shared and private contacts, import from and save to the iPhone's Contacts.
- **Me**: status, profile and photo, notification settings, chat privacy, server, sign out.
- **Push notifications**: once an admin adds the server's APNs key (Admin › Integrations › iPhone), notifications arrive on the phone and open where they point.

## Run it

1. Open `apps/ios/Cluster.xcodeproj` in Xcode 26 or later (Liquid Glass needs the iOS 26 SDK; the app still runs on iOS 17+).
2. Select the **Cluster** target › Signing & Capabilities › choose your team. The app uses Push Notifications and a shared keychain group.
3. Pick your iPhone or a simulator and Run.

New Swift files dropped into `Cluster/` are picked up automatically; the
project uses folder-synced groups, so there is no file list to maintain.

The **iOS app** workflow builds the app and runs `ClusterTests` on a
Simulator for every change under `apps/ios`.

Comfortaa is bundled under the SIL Open Font License (`Resources/Fonts`).
