import { useEffect, useState } from "react";
import { api, apiErrorText } from "../../core/api";
import { formatRelativeTime } from "../../core/format";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ClusterButton } from "../../components/ClusterButton";

type Invitation = { id: string; createdAt: string; expiresAt: string; status: "pending" | "accepted" | "revoked" | "expired" };
const LABEL: Record<Invitation["status"], string> = { pending: "Waiting", accepted: "Used", revoked: "Cancelled", expired: "Expired" };

/** Activation links sent to someone, and the way to cancel the one still open. */
export function PersonInvitations({ personId, name, refresh }: { personId: string; name: string; refresh: string }) {
  const [rows, setRows] = useState<Invitation[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const load = () => api<{ invitations: Invitation[] }>(`/api/admin/users/${encodeURIComponent(personId)}/account-invitations`).then((result) => result.invitations);
  useEffect(() => { let gone = false; setRows([]); setError(""); void load().then((next) => { if (!gone) setRows(next); }).catch(() => undefined); return () => { gone = true; }; }, [personId, refresh]);
  async function cancel(id: string) {
    if (!await confirmCluster({ title: "Cancel this link?", message: `${name} can't use it to set a password any more. You can send a new one.`, confirmLabel: "Cancel link", cancelLabel: "Keep it", tone: "danger" })) return;
    setBusy(true); setError("");
    try { await api(`/api/admin/account-invitations/${encodeURIComponent(id)}/revoke`, { method: "POST", body: "{}" }); setRows(await load()); }
    catch (cause) { setError(apiErrorText(cause)); }
    finally { setBusy(false); }
  }
  if (!rows.length) return null;
  return <div className="pp-invites"><h4>Activation links</h4>
    <ul>{rows.slice(0, 5).map((row) => <li key={row.id} data-status={row.status}><b>{LABEL[row.status]}</b>
      <small title={new Date(row.createdAt).toLocaleString()}>{row.status === "pending" ? `until ${new Date(row.expiresAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : `sent ${formatRelativeTime(row.createdAt)}`}</small>
      {row.status === "pending" ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void cancel(row.id)}>Cancel</ClusterButton> : null}</li>)}</ul>
    {error ? <p role="alert" className="pp-feedback error">{error}</p> : null}
  </div>;
}
