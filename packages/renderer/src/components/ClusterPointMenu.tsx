import { useId, useRef, useState, type ReactNode } from "react";
import { ClusterContextMenuSurface } from "./ClusterContextMenu";
import type { ClusterActionMenuItem } from "./ClusterContextActions";

/** Cluster's right-click menu wherever the pointer is. Shift+right-click keeps the browser's own. */
export function useClusterPointMenu(label: string): { open: (event: MouseEvent | React.MouseEvent, items: readonly ClusterActionMenuItem[]) => void; surface: ReactNode } {
  const [menu, setMenu] = useState<{ x: number; y: number; items: readonly ClusterActionMenuItem[] } | null>(null);
  const anchor = useRef<HTMLDivElement | null>(null);
  const surface = useRef<HTMLDivElement | null>(null);
  const id = useId();
  return {
    open(event, items) {
      if (event.defaultPrevented || event.shiftKey || !items.length || (event.target as HTMLElement | null)?.closest?.("input, textarea, select")) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    surface: <>
      <div ref={anchor} aria-hidden="true" style={{ position: "fixed", width: 1, height: 1, pointerEvents: "none", left: menu?.x || 0, top: menu?.y || 0 }} />
      <ClusterContextMenuSurface key={menu ? `${menu.x}:${menu.y}` : "closed"} id={id} open={Boolean(menu)} label={label} items={menu?.items || []} anchorRef={anchor} surfaceRef={surface} onDismiss={() => setMenu(null)} />
    </>,
  };
}
