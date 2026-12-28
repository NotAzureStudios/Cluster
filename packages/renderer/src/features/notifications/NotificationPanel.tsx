import { useState, type RefObject } from "react";
import type { NotificationFeedFilter, NotificationItem, NotificationLayout } from "@cluster/shared";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterFloatingSurface } from "../../components/ClusterFloatingSurface";
import { ClusterIcon } from "../../components/ClusterIcon";
import { NotificationFilters, NotificationList, NotificationPaused, NotificationViewMenu } from "./NotificationList";
import { useNotificationFeed } from "./use-notification-feed";
import "./notify.css";

/** The bell's panel: a drop-down, or a tall panel at the side for people who keep it open. */
export function NotificationPanel({ open, anchorRef, initialLayout, canOpen, onOpenItem, onOpenPage, onOpenSettings, onClose }: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  initialLayout: NotificationLayout;
  canOpen: (item: NotificationItem) => boolean;
  onOpenItem: (item: NotificationItem) => void;
  onOpenPage: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<NotificationFeedFilter>("all");
  const feed = useNotificationFeed({ active: open, filter });
  const side = (feed.feed?.layout || initialLayout).panel === "side";
  const leave = (go: () => void) => () => { onClose(); go(); };
  return <ClusterFloatingSurface open={open} anchorRef={anchorRef} placement="bottom-start" mobileMode="sheet" className={`nt-panel taskbar-floating-menu-v522${side ? " nt-panel--side" : ""}`} label="Notifications"
    onDismiss={(reason) => { if (reason === "escape" || !side) onClose(); }}>
    <header className="nt-panel__head">
      <h2>Notifications</h2>
      <span>
        {feed.unread.length ? <ClusterIconButton size="compact" label="Mark these read" onClick={() => void feed.read(feed.unread)}><ClusterIcon name="check" /></ClusterIconButton> : null}
        <NotificationViewMenu feed={feed} onOpenSettings={leave(onOpenSettings)} />
        <ClusterIconButton size="compact" label="Open full page" onClick={leave(onOpenPage)}><ClusterIcon name="fullscreen" /></ClusterIconButton>
        {side ? <ClusterIconButton size="compact" label="Close" className="nt-close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton> : null}
      </span>
    </header>
    <NotificationFilters filter={filter} feed={feed} onChange={setFilter} />
    <NotificationPaused feed={feed} />
    <div className="nt-panel__list"><NotificationList feed={feed} filter={filter} canOpen={canOpen} onOpen={(item) => { if (!item.read) void feed.read([item]); onClose(); onOpenItem(item); }} /></div>
  </ClusterFloatingSurface>;
}
