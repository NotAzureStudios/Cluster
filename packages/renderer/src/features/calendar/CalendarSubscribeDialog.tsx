import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterModal } from "../../components/ClusterModal";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { api, apiErrorPresentation } from "../../core/api";

type Feed = { enabled: boolean; url: string | null; webcal?: string };

/** The person's secret subscription link for phone and desktop calendars. */
export function CalendarSubscribeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!open) return;
    setNote("");
    api<Feed>("/api/me/calendar-feed").then(setFeed).catch((cause) => setNote(apiErrorPresentation(cause).message));
  }, [open]);

  async function change(method: "POST" | "DELETE", message?: string) {
    setBusy(true);
    try { setFeed(await api<Feed>("/api/me/calendar-feed", { method, ...(method === "POST" ? { body: "{}" } : {}) })); setNote(message || ""); }
    catch (cause) { setNote(apiErrorPresentation(cause).message); }
    finally { setBusy(false); }
  }

  async function replace() {
    if (!await confirmCluster({ title: "Make a new link?", message: "Calendars using the old link stop updating.", confirmLabel: "New link", tone: "danger" })) return;
    await change("POST", "New link ready.");
  }

  async function copy() {
    if (!feed?.url) return;
    try { await navigator.clipboard.writeText(feed.url); setNote("Copied."); } catch { setNote("Copy the link above."); }
  }

  return <ClusterModal open={open} onClose={onClose} busy={busy} backdropClassName="cluster-dialog-backdrop" className="cluster-dialog calendar-subscribe" ariaLabel="Subscribe to your calendar">
    <h2>Subscribe</h2>
    <p className="muted">Your events and due work in Apple Calendar, Google Calendar or Outlook. Updates hourly.</p>
    {feed?.enabled && feed.url ? <>
      <input className="calendar-subscribe__url" readOnly value={feed.url} onFocus={(event) => event.currentTarget.select()} aria-label="Subscription link" />
      <div className="button-row compact">
        <ClusterButton type="button" variant="primary" size="compact" onClick={() => void copy()}>Copy link</ClusterButton>
        {feed.webcal ? <ClusterButton type="button" variant="secondary" size="compact" onClick={() => { window.location.href = feed.webcal!; }}>Open in Calendar</ClusterButton> : null}
        <span className="calendar-subscribe__spacer" />
        <ClusterButton type="button" variant="quiet" size="compact" disabled={busy} onClick={() => void replace()}>New link</ClusterButton>
        <ClusterButton type="button" variant="quiet" size="compact" disabled={busy} onClick={() => void change("DELETE", "Link turned off.")}>Turn off</ClusterButton>
      </div>
      <p className="muted calendar-subscribe__hint">Anyone with this link can see these events. Keep it private.</p>
    </> : feed ? <div className="button-row compact">
      <ClusterButton type="button" variant="primary" size="compact" disabled={busy} onClick={() => void change("POST")}>Create link</ClusterButton>
    </div> : null}
    {note ? <p role="status" className="muted">{note}</p> : null}
    <div className="button-row compact calendar-subscribe__foot"><ClusterButton type="button" variant="secondary" size="compact" onClick={onClose}>Done</ClusterButton></div>
  </ClusterModal>;
}
