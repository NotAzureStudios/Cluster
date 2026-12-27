import { createNavigationState, navigationHash } from "../../core/navigation";
import { openDesktopWorkspaceWindow } from "../../core/desktop";
import { nativeShell } from "../mobile/native-shell";

type Openable = { id: string; type: string; title?: string; originRef?: string | null; projectId?: string | null; matchSeconds?: number };

/** The address of one Library item on its own. */
export const openItemUrl = (id: string) => `${window.location.origin}/#item/${encodeURIComponent(id)}`;
const ITEM_HASH = /^#item\/([A-Za-z0-9_-]{1,160})(?:\/at\/(\d{1,7}(?:\.\d{1,3})?))?$/;
export const openItemIdFromHash = (hash = window.location.hash) => ITEM_HASH.exec(hash)?.[1] || null;
/** Where in a video the address opens it. */
export const openItemMoment = (hash = window.location.hash) => { const at = ITEM_HASH.exec(hash)?.[2]; return at ? Number(at) : undefined; };

/** Boards and whiteboards have their own screens; everything else opens by itself. */
export function itemHash(item: Openable) {
  if (item.type === "board" && item.originRef) return navigationHash(createNavigationState("board", { projectId: item.projectId || undefined, boardId: item.originRef }));
  if (item.type === "whiteboard" && item.originRef) return navigationHash(createNavigationState("whiteboard", { projectId: item.projectId || undefined, whiteboardId: item.originRef }));
  return `#item/${encodeURIComponent(item.id)}${item.matchSeconds ? `/at/${Number(item.matchSeconds.toFixed(2))}` : ""}`;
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
