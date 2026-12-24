import { createNavigationState, navigationHash } from "../../core/navigation";
import { openDesktopWorkspaceWindow } from "../../core/desktop";
import { nativeShell } from "../mobile/native-shell";

type Openable = { id: string; type: string; title?: string; originRef?: string | null; projectId?: string | null };

/** The address of one Library item on its own. */
export const openItemUrl = (id: string) => `${window.location.origin}/#item/${encodeURIComponent(id)}`;
export const openItemIdFromHash = (hash = window.location.hash) => /^#item\/([A-Za-z0-9_-]{1,160})$/.exec(hash)?.[1] || null;

/** Boards and whiteboards have their own screens; everything else opens by itself. */
export function itemHash(item: Openable) {
  if (item.type === "board" && item.originRef) return navigationHash(createNavigationState("board", { projectId: item.projectId || undefined, boardId: item.originRef }));
  if (item.type === "whiteboard" && item.originRef) return navigationHash(createNavigationState("whiteboard", { projectId: item.projectId || undefined, whiteboardId: item.originRef }));
  return `#item/${encodeURIComponent(item.id)}`;
}

/** Open an item in its own tab, or its own window in the desktop app. False when it should open here instead. */
export function openItemInNewTab(item: Openable) {
  if (nativeShell) return false;
  const hash = itemHash(item);
  if (window.clusterDesktop?.openWorkspaceWindow) { void openDesktopWorkspaceWindow(hash.slice(1), (item.title || "Cluster").slice(0, 120)); return true; }
  const tab = window.open(`${window.location.origin}/${hash}`, "_blank");
  if (!tab) return false;
  tab.opener = null;
  return true;
}
