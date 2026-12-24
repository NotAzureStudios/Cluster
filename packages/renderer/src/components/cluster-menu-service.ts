import type { ClusterActionMenuItem } from "./ClusterContextActions";

export type ClusterMenuRequest = {
  key: number; x: number; y: number; label: string; items: readonly ClusterActionMenuItem[];
  /** What was right-clicked, so the menu belongs to the dialog it's in. */
  source: HTMLElement | null;
};
type MenuSource = () => { label: string; items: readonly ClusterActionMenuItem[] };

let current: ClusterMenuRequest | null = null;
let nextKey = 0;
const listeners = new Set<() => void>();
const publish = (request: ClusterMenuRequest | null) => { current = request; listeners.forEach((listener) => listener()); };

export const readClusterMenu = () => current;
export function subscribeClusterMenu(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export const closeClusterMenu = () => { if (current) publish(null); };
export function showClusterMenu(point: { x: number; y: number }, source: HTMLElement | null, label: string, items: readonly ClusterActionMenuItem[]) {
  if (items.length) publish({ key: nextKey += 1, x: point.x, y: point.y, label, items, source });
}

/** Text boxes keep the browser's menu: only it can paste and fix spelling. Shift always asks for the browser's. */
export function keepsBrowserMenu(event: Pick<MouseEvent, "shiftKey" | "target">) {
  return event.shiftKey || Boolean((event.target as HTMLElement | null)?.closest?.("input:not([type=checkbox], [type=radio], [type=button], [type=submit]), textarea, select, [contenteditable=true]"));
}

/** Answer a right-click with these actions, at the pointer. */
export function openClusterMenu(event: MouseEvent | React.MouseEvent, label: string, items: readonly ClusterActionMenuItem[]) {
  if (event.defaultPrevented || keepsBrowserMenu(event as MouseEvent) || !items.length) return;
  event.preventDefault();
  showClusterMenu({ x: event.clientX, y: event.clientY }, event.target as HTMLElement, label, items);
}

// Every ⋯ menu says what it holds, so right-clicking the row or card it sits in opens the same thing.
const sources = new WeakMap<Element, MenuSource>();
const ITEM = "li, article, tr, [role=row], [role=listitem], [role=treeitem], [role=option], [data-menu-item]";
export function registerClusterMenu(element: Element, read: MenuSource) {
  sources.set(element, read);
  element.setAttribute("data-cluster-menu", "");
  return () => { sources.delete(element); element.removeAttribute("data-cluster-menu"); };
}
/** The ⋯ menu of the item under the pointer, looking outward from the innermost one. */
export function itemMenuAt(target: Element) {
  for (let item = target.closest(ITEM); item; item = item.parentElement?.closest(ITEM) || null) {
    for (const menu of item.querySelectorAll("[data-cluster-menu]")) {
      const found = menu.closest(ITEM) === item ? sources.get(menu)?.() : null;
      if (found?.items.length) return found;
    }
  }
  return null;
}
/**
 * An item with buttons but no ⋯ menu: what its buttons do, by name. They're
 * pressed, not copied, so their own checks and confirmations still apply.
 */
export function buttonMenuAt(target: Element): { label: string; items: ClusterActionMenuItem[] } | null {
  // A wide button outside any list is a row too: a folder, a card, a line on My Work.
  const row = target.closest<HTMLElement>("button");
  const item = target.closest(ITEM) || (row && row.offsetWidth >= 160 ? row : null);
  if (!item || item.matches("[data-no-menu]")) return null;
  const name = (button: Element) => (button.getAttribute("aria-label") || button.textContent || "").trim();
  const buttons = (item.matches("button") ? [item] : [...item.querySelectorAll("button, [role=button]")]).filter((button): button is HTMLButtonElement => (button === item || button.closest(ITEM) === item) && !(button as HTMLButtonElement).disabled && button.getAttribute("aria-haspopup") !== "menu" && !["radio", "tab", "switch", "checkbox"].includes(button.getAttribute("role") || ""));
  if (!buttons.length || buttons.length > 9) return null;
  const small = (button: Element) => Boolean(button.getAttribute("aria-label")) && !button.textContent?.trim() || (button.textContent || "").trim().length <= 24;
  // The button that covers the item opens it.
  const main = buttons.find((button) => !small(button) || button.offsetWidth * button.offsetHeight > (item as HTMLElement).offsetWidth * (item as HTMLElement).offsetHeight * .4);
  const actions = buttons.filter((button) => button !== main && name(button));
  if (!main && actions.length === 1) return { label: name(actions[0]), items: [{ id: "open", label: "Open", icon: "chevron-right", onSelect: () => actions[0].click() }] };
  return { label: "Actions", items: [
    ...(main ? [{ id: "open", label: "Open", icon: "chevron-right" as const, onSelect: () => main.click() }] : []),
    ...actions.map((button, index) => {
      const label = name(button), icon = button.querySelector<SVGElement>("[data-icon-name]")?.dataset.iconName as ClusterActionMenuItem["icon"];
      return { id: `button-${index}`, label, icon, danger: /^(delete|remove|trash|archive)\b/i.test(label), onSelect: () => button.click() };
    }),
  ] };
}
/** The ⋯ menus in the page's own header. */
export function pageMenus(root: ParentNode | null) {
  return root ? [...root.querySelectorAll(".page-head [data-cluster-menu]")].filter((menu) => menu.getClientRects().length).flatMap((menu) => sources.get(menu)?.() || []) : [];
}

let page: (() => ClusterActionMenuItem[]) | null = null;
/** What empty space offers, set by whichever shell is open. */
export function setPageMenu(read: (() => ClusterActionMenuItem[]) | null) { page = read; return () => { if (page === read) page = null; }; }
export const readPageMenu = () => page?.() || [];
