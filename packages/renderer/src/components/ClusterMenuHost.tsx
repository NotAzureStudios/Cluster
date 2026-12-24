import { useEffect, useRef, useSyncExternalStore } from "react";
import { copyClusterText } from "../core/clipboard";
import type { ClusterActionMenuItem } from "./ClusterContextActions";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterMenuItems } from "./ClusterMenuItems";
import { focusMenuItem, focusMenuLetter } from "./cluster-menu-navigation";
import { buttonMenuAt, closeClusterMenu, itemMenuAt, keepsBrowserMenu, readClusterMenu, readPageMenu, showClusterMenu, subscribeClusterMenu, type ClusterMenuRequest } from "./cluster-menu-service";
import { useClusterMenuExecution } from "./useClusterMenuExecution";

const split = (items: readonly ClusterActionMenuItem[]) => {
  const first = items.findIndex((item) => !item.quick);
  return items.map((item, index) => index === first ? { ...item, separatorBefore: true } : item);
};

/** What right-clicking here offers when nothing nearer answered. */
function menuFor(target: Element): { label: string; items: ClusterActionMenuItem[] } | null {
  const text = String(window.getSelection() || "").trim();
  const link = target.closest<HTMLAnchorElement>("a[href]");
  const place = target.closest<HTMLElement>("[data-open-hash]");
  const image = target.closest<HTMLImageElement>("img[src]");
  const url = link?.href || (place ? `${window.location.origin}/${place.dataset.openHash}` : "");
  const item = itemMenuAt(target) || buttonMenuAt(target);
  const has = (id: string) => item?.items.some((entry) => entry.id === id || entry.id.replace("_", "-") === id);
  const near: ClusterActionMenuItem[] = [
    ...(text ? [{ id: "copy-text", label: "Copy", icon: "copy", onSelect: () => void copyClusterText(text) } as ClusterActionMenuItem] : []),
    ...(place && !has("open") ? [{ id: "open", label: "Open", icon: "chevron-right", onSelect: () => { window.location.hash = place.dataset.openHash!; } } as ClusterActionMenuItem] : []),
    ...(url ? [{ id: "open-tab", label: "Open in new tab", icon: "arrow", onSelect: () => void window.open(url, "_blank", "noopener") } as ClusterActionMenuItem] : []),
    ...(url && !has("copy-link") ? [{ id: "copy-address", label: "Copy link", icon: "link", onSelect: () => void copyClusterText(url) } as ClusterActionMenuItem] : []),
    ...(image && /^(https?|blob):/.test(image.src) && !item ? [{ id: "open-image", label: "Open image", icon: "image", onSelect: () => void window.open(image.src, "_blank", "noopener") } as ClusterActionMenuItem] : []),
  ];
  const own = item ? near.length ? [...near, ...split(item.items)] : [...item.items] : near;
  if (own.length > 1) return { label: item?.label || "Actions", items: own };
  // One action is hardly a menu, so the page's follow it.
  const page = readPageMenu();
  return own.length || page.length ? { label: item?.label || "Page actions", items: [...own, ...(own.length ? split(page) : page)] } : null;
}

/** The one menu every right-click opens. */
export function ClusterMenuHost() {
  const request = useSyncExternalStore(subscribeClusterMenu, readClusterMenu, readClusterMenu);
  useEffect(() => {
    // On the window, so anything with its own answer has already given it.
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || !target || keepsBrowserMenu(event)) return;
      if (target.closest("[role=menu]")) { event.preventDefault(); return; }
      // A long press on a phone selects text, unless it's on something with actions of its own.
      if (window.matchMedia("(pointer: coarse)").matches && !itemMenuAt(target)) return;
      const menu = menuFor(target);
      if (!menu) return;
      event.preventDefault();
      showClusterMenu({ x: event.clientX, y: event.clientY }, target as HTMLElement, menu.label, menu.items);
    };
    const onLeave = () => closeClusterMenu();
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("hashchange", onLeave);
    window.addEventListener("blur", onLeave);
    return () => { window.removeEventListener("contextmenu", onContextMenu); window.removeEventListener("hashchange", onLeave); window.removeEventListener("blur", onLeave); };
  }, []);
  return request ? <OpenMenu key={request.key} request={request} /> : null;
}

function OpenMenu({ request }: { request: ClusterMenuRequest }) {
  const actionExecution = useClusterMenuExecution();
  const surface = useRef<HTMLDivElement | null>(null);
  const anchor = useRef<HTMLDivElement | null>(null);
  const before = useRef(document.activeElement as HTMLElement | null);
  const close = () => closeClusterMenu();
  return <>
    <div ref={anchor} aria-hidden="true" style={{ position: "fixed", width: 1, height: 1, pointerEvents: "none", left: request.x, top: request.y }} />
    <ClusterFloatingSurface open anchorRef={anchor} owner={request.source} surfaceRef={surface} role="menu" label={request.label} placement="point" mobileMode="sheet"
      autoFocus="first" autoFocusSelector={'button[role="menuitem"]:not(:disabled)'} className="cluster-action-menu-panel-v428"
      canDismiss={() => !actionExecution.isExecuting()}
      onDismiss={(reason) => { if (!actionExecution.busy && !actionExecution.isExecuting()) { close(); if (reason === "escape") before.current?.focus?.({ preventScroll: true }); } }}
      onKeyDown={(event) => { if (focusMenuItem(surface.current, event.key) || focusMenuLetter(surface.current, event)) event.preventDefault(); }}>
      <ClusterMenuItems items={request.items} execution={actionExecution} onClose={close} surfaceRef={surface} />
    </ClusterFloatingSurface>
  </>;
}
