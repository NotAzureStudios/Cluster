# Cluster Source Control for Unreal Engine

An Unreal Editor revision control provider (`ISourceControlProvider`, named **Cluster**) that works through Cluster Desktop. Unreal never runs Git or holds a token: Cluster Desktop's Git engine does the work, with its own Git and Git LFS and the sign-in from the app.

Unreal Editor → this plugin → Cluster Desktop's Git engine (local, authenticated) → Git / Git LFS

## Install

Cluster Desktop installs and updates the plugin. In Library → Downloads, each Unreal project in your trusted repositories gets Install, Update, Remove and an auto-update switch. The plugin goes into `<Project>/Plugins/ClusterSourceControl`, kept out of Git, and is only swapped while the editor has the project closed. C++ projects build it with the project; Blueprint-only projects get a build made with their engine. Desktop also selects Cluster as the project's provider.

Requires Unreal Engine 5.4 or later; written against 5.8.

## In the editor

- **Status badges** in the Content Browser: modified, added, deleted, conflicted, not tracked, and locked by you or by someone else (with their name).
- **Check Out** takes the Git LFS lock on lockable assets (`.uasset`, `.umap` and the like). Others see who holds it.
- **Check In** commits and pushes, then releases your locks once the push lands. A failed push keeps the locks.
- **Sync** gets the latest from the team.
- **Revert**, **Mark for Add** and **Delete**.
- **History and Diff** for any asset, using exact older versions fetched by Desktop.
- **Progress and Cancel**: Check In and Sync show Desktop's progress, as a dialog when the editor waits or a notification when it doesn't.
- Status checks run in the background, so browsing content never waits on Git.

If Desktop isn't running, the Revision Control settings say so and offer **Open Cluster Desktop**.

## Not yet verified

Not yet compiled or runtime-certified against Unreal Engine 5.8; nothing here has run in the editor. To check on first use: provider selection and connection, badges for each state, locks between two computers, Check In / Sync with progress and Cancel, History and Diff, and recovery when Desktop closes while the editor is open.

The protocol is `packages/shared/src/workstation-source-control-contracts.ts`; Unreal-specific behaviour stays in this plugin.
