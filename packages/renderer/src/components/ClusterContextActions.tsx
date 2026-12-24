import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ClusterActionGroup, ClusterButton, ClusterIconButton } from "./ClusterButton";
import { ClusterIcon, type ClusterIconName } from "./ClusterIcon";
import { ClusterToolbar } from "./ClusterToolbar";
import { confirmCluster } from "./cluster-dialog-service";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterMenuItems } from "./ClusterMenuItems";
import { registerClusterMenu } from "./cluster-menu-service";
import { focusMenuItem, focusMenuLetter } from "./cluster-menu-navigation";
import { useClusterMenuExecution } from "./useClusterMenuExecution";
import type { ClusterMenuAction } from "./cluster-menu-action-outcome";
import { useClusterHistoryExecution } from "./useClusterHistoryExecution";

export type ClusterActionMenuItem = {
  id: string;
  label: string;
  description?: string;
  icon?: ClusterIconName;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
  /** Everyday actions sit in a row of icons at the top. */
  quick?: boolean;
  /** Keys that do the same thing, such as "Mod+C". Only ones that really work. */
  shortcut?: string;
  /** The current choice, in a list of them. */
  checked?: boolean;
} & ({ onSelect: ClusterMenuAction; items?: undefined } | { onSelect?: undefined; /** Opens to the side. */ items: ClusterActionMenuItem[] });

export function ClusterActionMenu({
  label,
  items,
  triggerLabel = "More",
  iconOnly = false,
  align = "end",
  className = "",
  icon = "more",
}: {
  label: string;
  items: ClusterActionMenuItem[];
  triggerLabel?: string;
  iconOnly?: boolean;
  /** The trigger's glyph; "more" (⋯) unless the menu is, say, a create menu (+). */
  icon?: ClusterIconName;
  align?: "start" | "end";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const actionExecution = useClusterMenuExecution();

  // Right-clicking the row or card this sits in opens the same actions.
  const hostRef = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ label, items });
  latest.current = { label, items };
  useEffect(() => registerClusterMenu(hostRef.current!, () => latest.current), []);

  const triggerProps = {
    ref: triggerRef,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    onClick: () => { if (!actionExecution.isExecuting()) setOpen((value) => !value); },
  };

  return (
    <div ref={hostRef} className={`cluster-action-menu-v428 align-${align} ${className}`.trim()}>
      {iconOnly ? (
        <ClusterIconButton {...triggerProps} disabled={actionExecution.busy} label={label} size="compact"><ClusterIcon name={icon} /></ClusterIconButton>
      ) : (
        <ClusterButton {...triggerProps} disabled={actionExecution.busy} variant="secondary" size="compact"><ClusterIcon name={icon} />{triggerLabel}</ClusterButton>
      )}
      <ClusterFloatingSurface
        open={open}
        anchorRef={triggerRef}
        surfaceRef={menuRef}
        id={id}
        role="menu"
        label={label}
        placement={align === "end" ? "bottom-end" : "bottom-start"}
        mobileMode="sheet"
        autoFocus="first"
        autoFocusSelector={'button[role="menuitem"]:not(:disabled)'}
        className="cluster-action-menu-panel-v428"
        canDismiss={() => !actionExecution.isExecuting()}
        onDismiss={() => { if (!actionExecution.busy && !actionExecution.isExecuting()) setOpen(false); }}
        onKeyDown={(event) => { if (focusMenuItem(menuRef.current, event.key) || focusMenuLetter(menuRef.current, event)) event.preventDefault(); }}
      >
        <ClusterMenuItems items={items} execution={actionExecution} onClose={() => setOpen(false)} surfaceRef={menuRef} />
      </ClusterFloatingSurface>
    </div>
  );
}

export function ClusterBulkActionBar({ selectionCount, label, onClear, className = "", children }: { selectionCount: number; label: string; onClear?: () => void; className?: string; children: ReactNode }) {
  if (selectionCount <= 0) return null;
  return (
    <ClusterToolbar label={label} className={`cluster-bulk-action-bar-v428 ${className}`.trim()}>
      <div className="cluster-bulk-selection-v428" aria-live="polite"><strong>{selectionCount}</strong><span>selected</span></div>
      <ClusterActionGroup label={label} className="cluster-bulk-actions-v428">{children}</ClusterActionGroup>
      {onClear ? <ClusterButton variant="quiet" size="compact" onClick={onClear}>Clear selection</ClusterButton> : null}
    </ClusterToolbar>
  );
}

export function ClusterUndoBar({ message, onUndo, onDismiss, className = "" }: { message: string; onUndo: () => void | Promise<void>; onDismiss?: () => void; className?: string }) {
  const history = useClusterHistoryExecution();
  return (
    <div className={`cluster-undo-bar-v428 ${className}`.trim()} role="status">
      <span>{message}</span>
      <ClusterActionGroup label="Recovery actions">
        <ClusterButton size="compact" busy={history.busy} onClick={() => history.execute(onUndo)}>Undo</ClusterButton>
        {onDismiss ? <ClusterIconButton label="Dismiss recovery message" size="compact" disabled={history.busy} onClick={() => { if (!history.isExecuting()) onDismiss(); }}><ClusterIcon name="close" /></ClusterIconButton> : null}
      </ClusterActionGroup>
      {history.error ? <span role="alert" className="cluster-history-error-v547">{history.error}</span> : null}
    </div>
  );
}

export function ClusterHistoryActions({
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  className = "",
}: {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
  onUndo: () => void | Promise<void>;
  onRedo: () => void | Promise<void>;
  className?: string;
}) {
  const history = useClusterHistoryExecution();
  return (
    <div className="cluster-history-action-shell-v547">
    <ClusterActionGroup label="History actions" className={className}>
      <ClusterButton variant="quiet" size="compact" disabled={!canUndo || history.busy} title={undoLabel ? `Undo ${undoLabel}` : "Nothing to undo"} onClick={() => history.execute(onUndo)}>Undo</ClusterButton>
      <ClusterButton variant="quiet" size="compact" disabled={!canRedo || history.busy} title={redoLabel ? `Redo ${redoLabel}` : "Nothing to redo"} onClick={() => history.execute(onRedo)}>Redo</ClusterButton>
    </ClusterActionGroup>
    {history.error ? <span role="alert" className="cluster-history-error-v547">{history.error}</span> : null}
    </div>
  );
}


export type ClusterBulkActionResult = {
  applied: number;
  skipped?: number;
  failed?: number;
  message?: string;
};

export function ClusterBulkActionFeedback({ result, className = "" }: { result: ClusterBulkActionResult | null; className?: string }) {
  if (!result) return null;
  const skipped = Math.max(0, result.skipped || 0);
  const failed = Math.max(0, result.failed || 0);
  const summary = result.message || `${result.applied} updated${skipped ? ` · ${skipped} skipped` : ""}${failed ? ` · ${failed} failed` : ""}.`;
  return <div className={`cluster-undo-bar-v428 ${className}`.trim()} role={failed ? "alert" : "status"} aria-live={failed ? "assertive" : "polite"}><span>{summary}</span></div>;
}

export function ClusterRowActions({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return <ClusterActionGroup label={label} className={`cluster-row-actions-v428 ${className}`.trim()}>{children}</ClusterActionGroup>;
}

export async function confirmDestructiveAction({
  title,
  message,
  confirmLabel = "Delete",
}: {
  title: string;
  message: string;
  confirmLabel?: string;
}) {
  return confirmCluster({
    title,
    message,
    confirmLabel,
    tone: "danger",
  });
}

export function ClusterRecoveryNotice({
  message,
  actionLabel = "Undo",
  onAction,
  onDismiss,
}: {
  message: string;
  actionLabel?: string;
  onAction: () => void | Promise<void>;
  onDismiss?: () => void;
}) {
  const history = useClusterHistoryExecution();
  return (
    <div className="cluster-undo-bar-v428 cluster-recovery-notice-v496" role="status" aria-live="polite">
      <span>{message}</span>
      <ClusterActionGroup label="Recovery actions">
        <ClusterButton size="compact" busy={history.busy} disabled={history.busy} onClick={() => history.execute(onAction)}>{actionLabel}</ClusterButton>
        {onDismiss ? <ClusterIconButton label="Dismiss recovery message" size="compact" disabled={history.busy} onClick={() => { if (!history.isExecuting()) onDismiss(); }}><ClusterIcon name="close" /></ClusterIconButton> : null}
      </ClusterActionGroup>
      {history.error ? <span role="alert" className="cluster-history-error-v547">{history.error}</span> : null}
    </div>
  );
}
