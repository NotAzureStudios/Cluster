import { useEffect, useRef, useState } from "react";
import { ClusterButton } from "./ClusterButton";
import { ClusterIcon, type ClusterIconName } from "./ClusterIcon";
import { runtimeStyle } from "../core/runtime-style";
import { ClusterActionMenu } from "./ClusterContextActions";
import { ClusterTextarea } from "./ClusterNativeControls";
import { PersonPicture } from "./PersonAvatar";
import { dismissToast, subscribeToastPosition, subscribeToasts, type ClusterToast, type ClusterToastAction, type ClusterToastPosition } from "../core/toasts";
import "./cluster-toasts.css";

const TONE_ICON: Record<ClusterToast["tone"], ClusterIconName> = { info: "bell", success: "check", warning: "warning", danger: "warning" };

/* The toast stack: in the corner the user picked (top right by default),
   newest nearest the edge. Three are visible; the rest wait. Timers pause on hover, on focus and while the
   window is hidden, so nothing expires unseen. */
export function ClusterToasts() {
  const [items, setItems] = useState<ClusterToast[]>([]);
  const [position, setPosition] = useState<ClusterToastPosition>("top-right");
  useEffect(() => subscribeToasts(setItems), []);
  useEffect(() => subscribeToastPosition(setPosition), []);
  const top = position.startsWith("top");
  const newest = items.slice(0, 3);
  const visible = top ? newest : [...newest].reverse();
  const more = items.length > newest.length ? <span className="ct-more">+{items.length - newest.length} more</span> : null;
  return <section className="ct-stack" data-position={position} aria-label="Notifications" aria-live="polite">
    {top ? null : more}
    {visible.map((toast) => <ToastCard key={toast.id} toast={toast} />)}
    {top ? more : null}
  </section>;
}

function ToastCard({ toast }: { toast: ClusterToast }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(toast.duration || 0);
  const startedAt = useRef(0);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const [asking, setAsking] = useState<ClusterToastAction | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const enough = text.trim().length >= (asking?.input?.min || 1);
  async function run(action: ClusterToastAction, words?: string) {
    setSending(true); setProblem("");
    try { await action.onSelect(words); dismissToast(toast.id); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : "That didn't work."); setSending(false); }
  }
  // Nobody loses a half-written reply to a timer.
  const running = Boolean(toast.duration) && !paused && !hidden && !asking && !sending;
  useEffect(() => {
    if (!running) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => dismissToast(toast.id), remaining.current);
    return () => { window.clearTimeout(timer); remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current)); };
  }, [running, toast.id]);
  const icon = <ClusterIcon name={toast.icon || TONE_ICON[toast.tone]} />;
  const body = <>
    {toast.person
      ? <span className="ct-avatar" aria-hidden="true"><span><PersonPicture userId={toast.person.id} name={toast.person.name} imageUrl={toast.person.avatarUrl} /></span><span className="ct-badge">{icon}</span></span>
      : <span className="ct-icon" aria-hidden="true">{icon}</span>}
    <span className="ct-copy">
      <strong>{toast.title}</strong>
      {toast.message ? <span>{toast.message}</span> : null}
    </span>
  </>;
  const when = toast.at ? (Date.now() - new Date(toast.at).getTime() < 60_000 ? "now" : new Date(toast.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) : "now";
  return <article className="ct" data-tone={toast.tone} role={toast.tone === "danger" ? "alert" : "status"}
    onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    {toast.duration ? <i className="ct-timer" data-running={running || undefined} style={runtimeStyle({ "--ct-duration": `${toast.duration}ms` })} aria-hidden="true" /> : null}
    <header className="ct-head">
      <span className="ct-app" aria-hidden="true">{icon}</span>
      <small>{toast.label || "Cluster"}</small>
      <time>{when}</time>
      {toast.later?.length ? <ClusterActionMenu iconOnly icon="clock" label="Remind me later" className="ct-later" items={toast.later.map((entry) => ({ id: entry.label, label: entry.label, onSelect: () => { entry.onSelect(); dismissToast(toast.id); } }))} /> : null}
      <ClusterButton unstyled type="button" className="ct-close" aria-label="Dismiss" onClick={() => dismissToast(toast.id)}><ClusterIcon name="close" /></ClusterButton>
    </header>
    <div className="ct-main">
      {toast.onOpen
        ? <ClusterButton unstyled type="button" className="ct-body" onClick={() => { toast.onOpen?.(); dismissToast(toast.id); }}>{body}</ClusterButton>
        : <div className="ct-body">{body}</div>}
      {toast.action ? <ClusterButton size="compact" variant="secondary" className="ct-action" onClick={() => { toast.action?.onSelect(); dismissToast(toast.id); }}>{toast.action.label}</ClusterButton> : null}
    </div>
    {asking ? <form className="ct-compose" onSubmit={(event) => { event.preventDefault(); if (enough) void run(asking, text.trim()); }}>
      <ClusterTextarea autoFocus rows={2} maxLength={2000} value={text} disabled={sending} placeholder={asking.input?.placeholder} aria-label={asking.input?.placeholder} onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (enough) void run(asking, text.trim()); } if (event.key === "Escape") setAsking(null); }} />
      <ClusterButton size="compact" variant="quiet" onClick={() => setAsking(null)}>Cancel</ClusterButton>
      <ClusterButton type="submit" size="compact" variant="primary" busy={sending} disabled={!enough}>{asking.label === "Reply" ? "Send" : asking.label}</ClusterButton>
    </form> : toast.actions?.length ? <div className="ct-actions">{toast.actions.map((action) => <ClusterButton key={action.label} size="compact" variant={action.primary ? "primary" : "secondary"} disabled={sending} onClick={() => action.input ? setAsking(action) : void run(action)}>{action.label}</ClusterButton>)}</div> : null}
    {problem ? <p className="ct-problem" role="alert">{problem}</p> : null}
  </article>;
}
