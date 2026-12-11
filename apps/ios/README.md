# Cluster for iOS

A native SwiftUI app (iOS 17+, Liquid Glass on iOS 26) for Cluster. It signs in to your studio's
server with the same session, CSRF and 2FA rules as the web app.

- **Home**: Home banners, unread announcements, today's schedule, your next tasks, and search across Cluster.
- **Scan**: scan labels one after another; each one slides up the item with check in or out. Admins can also scan maker barcodes and serials that match an item's reference. Torch and typed codes too.
- **Tasks**: everything assigned to you, grouped by when it's due, and forms to fill in. **Calendar** lists the next two weeks, adds events and meetings, and subscribes the iPhone's Calendar to your Cluster calendar.
- **Forms**: fill in assigned and available forms, with drafts that save as you type.
- **Projects**: progress, boards, cards. Move cards, tick checklists, comment. Admins start new projects. **Channels** shows YouTube numbers and videos.
- **Library**: browse, preview, upload (including to object storage), write notes live with others, new folders with colour and icon, rename, move, share and delete. **Packets** to read, download and acknowledge. **Inventory**: a scan button, what's checked out to you and licence keys; admins get totals, the catalogue as a searchable photo grid, check in and out, and approvals.
- **Chat**: announcements (acknowledge, post if you manage them), direct messages and named groups (replies, reactions, photos and videos, things shared from Cluster, read receipts, typing, mute), and player/client tickets.
- **Contacts** (in Chat): shared and private contacts, import from and save to the iPhone's Contacts.
- **Me**: status, profile and photo, notification settings, chat privacy, Face ID instead of the PIN, server, sign out.
- **Push notifications**: once an admin adds the server's APNs key (Admin › Integrations › iPhone), notifications arrive on the phone and open where they point. Reply to messages and mark notifications read from the notification.
- **Face ID**: clock in and out, reveal licence keys and other PIN steps with Face ID. The phone keeps a Secure Enclave key; the server checks a one-time signed challenge.
- **Meeting countdowns**: a Live Activity on the Lock Screen and Dynamic Island from 15 minutes before a meeting until it ends, started by the server over push (iOS 17.2+).
- **Widgets**: tasks (tick them off in place), time clock, inbox, messages, Library, announcements and service status (admins).
- **Control Center and Action button** (iOS 18): clock in/out, scan, new note, search, inbox.
- **Siri and Shortcuts**: clock in or out, what's next, complete a task, scan, new note, search, open inbox. Home Screen quick actions for clock, scan, note and search.

## Run it

1. Open `apps/ios/Cluster.xcodeproj` in Xcode 26 or later (Liquid Glass needs the iOS 26 SDK; the app still runs on iOS 17+).
2. Select the **Cluster** target › Signing & Capabilities › choose your team. The app uses Push Notifications and a shared keychain group.
3. Pick your iPhone or a simulator and Run.

New Swift files dropped into `Cluster/` are picked up automatically; the
project uses folder-synced groups, so there is no file list to maintain.

The **iOS app** workflow builds the app and runs `ClusterTests` on a
Simulator for every change under `apps/ios`.

Comfortaa is bundled under the SIL Open Font License (`Resources/Fonts`).
