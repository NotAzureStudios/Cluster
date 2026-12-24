import { useEffect, useRef, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { ClusterActionMenuItem } from "./ClusterContextActions";
import { movedBeyondLongPress } from "./cluster-menu-navigation";
import { openClusterMenu, showClusterMenu } from "./cluster-menu-service";

/** Right-click, long press or the menu key on something opens its actions where you pointed. */
export function useClusterContextMenu<T extends HTMLElement = HTMLElement>({ label, items, disabled = false, longPressMs = 560 }: { label: string; items: () => readonly ClusterActionMenuItem[]; disabled?: boolean; longPressMs?: number }) {
  const longPressRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressResetTimerRef = useRef<number | null>(null);
  const clearLongPress = () => {
    if (longPressRef.current != null) window.clearTimeout(longPressRef.current);
    longPressRef.current = null;
    longPressOriginRef.current = null;
  };
  const resetClickSuppression = () => {
    suppressNextClickRef.current = false;
    if (suppressResetTimerRef.current != null) window.clearTimeout(suppressResetTimerRef.current);
    suppressResetTimerRef.current = null;
  };
  useEffect(() => {
    if (disabled) { clearLongPress(); resetClickSuppression(); }
    return () => { clearLongPress(); resetClickSuppression(); };
  }, [disabled]);
  const targetProps: Pick<HTMLAttributes<T>, "onContextMenu" | "onPointerDown" | "onPointerUp" | "onPointerCancel" | "onPointerMove" | "onPointerLeave" | "onKeyDown" | "onClickCapture"> & Record<string, unknown> = {
    "aria-haspopup": "menu",
    onContextMenu: (event) => { if (!disabled) openClusterMenu(event, label, items()); },
    onPointerDown: (event: ReactPointerEvent<T>) => {
      clearLongPress();
      resetClickSuppression();
      if (disabled || event.pointerType === "mouse") return;
      const point = { x: event.clientX, y: event.clientY }, source = event.currentTarget;
      longPressOriginRef.current = point;
      longPressRef.current = window.setTimeout(() => {
        clearLongPress();
        // Browsers can synthesize a click after the long-press pointerup.
        // That click must not also open the underlying card or table row.
        suppressNextClickRef.current = true;
        suppressResetTimerRef.current = window.setTimeout(resetClickSuppression, 900);
        showClusterMenu(point, source, label, items());
      }, Math.max(300, longPressMs));
    },
    onPointerUp: clearLongPress,
    onPointerCancel: () => { clearLongPress(); resetClickSuppression(); },
    onPointerLeave: clearLongPress,
    onPointerMove: (event: ReactPointerEvent<T>) => {
      if (event.pointerType === "mouse" || longPressRef.current == null || !longPressOriginRef.current) return;
      if (movedBeyondLongPress(longPressOriginRef.current, { x: event.clientX, y: event.clientY })) clearLongPress();
    },
    onClickCapture: (event) => {
      if (!suppressNextClickRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      resetClickSuppression();
    },
    onKeyDown: (event: ReactKeyboardEvent<T>) => { if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") { event.preventDefault(); event.stopPropagation(); const box = event.currentTarget.getBoundingClientRect(); showClusterMenu({ x: box.left + 12, y: box.top + Math.min(box.height, 32) }, event.currentTarget, label, items()); } },
  };
  return targetProps;
}
