import { useEffect, useRef, useState, type RefObject } from "react";
import { ClusterButton } from "./ClusterButton";
import type { ClusterActionMenuItem } from "./ClusterContextActions";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterIcon } from "./ClusterIcon";
import { actionMenuSeparatorBefore, focusMenuItem, focusMenuLetter } from "./cluster-menu-navigation";
import type { useClusterMenuExecution } from "./useClusterMenuExecution";

const APPLE = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** "Mod+Shift+C" as this computer writes it. */
export function shortcutLabel(shortcut: string) {
  const keys = shortcut.split("+").map((key) => APPLE ? ({ Mod: "⌘", Shift: "⇧", Alt: "⌥", Delete: "⌫", Enter: "↩" } as Record<string, string>)[key] || key : key === "Mod" ? "Ctrl" : key === "Delete" ? "Del" : key);
  return keys.join(APPLE ? "" : "+");
}
const narrow = () => window.innerWidth <= 640;

/**
 * What's inside every Cluster menu: a row of icons for the everyday actions,
 * then the rest with their shortcuts, and lists that open to the side.
 */
export function ClusterMenuItems({ items, execution, onClose, surfaceRef }: {
  items: readonly ClusterActionMenuItem[];
  execution: ReturnType<typeof useClusterMenuExecution>;
  onClose: () => void;
  surfaceRef: RefObject<HTMLDivElement | null>;
}) {
  const [sub, setSub] = useState<{ id: string; focus: boolean } | null>(null);
  const timer = useRef(0);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const anchor = useRef<HTMLElement | null>(null);
  const subRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const quick = items.filter((item) => item.quick && item.icon);
  const row = quick.length > 1 ? quick : [];
  const rest = items.filter((item) => !row.includes(item));
  const openSub = (id: string, focus: boolean) => { window.clearTimeout(timer.current); anchor.current = triggers.current.get(id) || null; setSub({ id, focus }); };
  const later = (run: () => void, wait: number) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(run, wait); };
  const button = (item: ClusterActionMenuItem, compact = false) => <ClusterButton unstyled type="button" role="menuitem"
    ref={(node: HTMLButtonElement | null) => { if (node) triggers.current.set(item.id, node); else triggers.current.delete(item.id); }}
    disabled={item.disabled || execution.busy} aria-busy={execution.pendingId === item.id} aria-checked={undefined}
    aria-label={compact ? item.label : undefined} aria-haspopup={item.items ? "menu" : undefined} aria-expanded={item.items ? sub?.id === item.id : undefined}
    className={item.danger ? "danger" : ""} title={compact ? `${item.label}${item.shortcut ? ` (${shortcutLabel(item.shortcut)})` : ""}` : item.description || undefined}
    // A pointer crossing other rows on its way to the open list shouldn't close it.
    onPointerEnter={(event) => { if (event.pointerType !== "mouse") return; if (item.items) later(() => openSub(item.id, false), sub ? 220 : 90); else if (sub) later(() => setSub(null), 280); }}
    onKeyDown={(event) => { if (item.items && event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); openSub(item.id, true); } }}
    onClick={() => item.items ? (sub?.id === item.id && narrow() ? setSub(null) : openSub(item.id, false)) : execution.execute(item.id, item.onSelect!, onClose)}>
    {item.icon ? <ClusterIcon name={item.icon} /> : null}
    {compact ? null : <><span><strong>{item.label}</strong></span>{item.checked ? <ClusterIcon name="check" /> : null}{item.items ? <ClusterIcon name="chevron-right" className="cluster-action-menu-more" /> : item.shortcut ? <kbd>{shortcutLabel(item.shortcut)}</kbd> : null}</>}
  </ClusterButton>;
  const openItem = rest.find((item) => item.id === sub?.id && item.items);
  return <>
    {row.length ? <div className="cluster-action-menu-quick" role="group" aria-label="Quick actions">{row.map((item) => <span key={item.id}>{button(item, true)}</span>)}</div> : null}
    {rest.map((item, index) => <div key={item.id} className="cluster-action-menu-entry-v428" data-open={openItem === item || undefined}>
      {actionMenuSeparatorBefore(rest, index) ? <div role="separator" className="cluster-action-menu-separator-v428" /> : null}
      {button(item)}
      {openItem === item && narrow() ? <div className="cluster-action-menu-inline"><ClusterMenuItems items={item.items!} execution={execution} onClose={onClose} surfaceRef={surfaceRef} /></div> : null}
    </div>)}
    {execution.error ? <p role="alert" className="cluster-menu-execution-error">{execution.error}</p> : null}
    {openItem && !narrow() ? <ClusterFloatingSurface key={openItem.id} open anchorRef={anchor} surfaceRef={subRef} role="menu" label={openItem.label} placement="side" mobileMode="popover"
      autoFocus={sub!.focus ? "first" : "none"} className="cluster-action-menu-panel-v428"
      onPointerEnter={() => window.clearTimeout(timer.current)}
      onDismiss={(reason, target) => { if (reason === "outside" && !surfaceRef.current?.contains(target || null)) onClose(); else setSub(null); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "ArrowLeft") { event.preventDefault(); setSub(null); anchor.current?.focus({ preventScroll: true }); }
        else if (focusMenuItem(subRef.current, event.key) || focusMenuLetter(subRef.current, event)) event.preventDefault();
      }}>
      <ClusterMenuItems items={openItem.items!} execution={execution} onClose={onClose} surfaceRef={subRef} />
    </ClusterFloatingSurface> : null}
  </>;
}
