import { useEffect, useState } from "react";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterToggle } from "../../components/ClusterToggle";
import { ClusterNativeSelect, ClusterInput } from "../../components/ClusterNativeControls";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { api, ApiError } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { formatRelativeTime } from "../../core/format";
import type { ShareRole } from "./share-client";
import "./share-dialog.css";

type Sharing = {
  item: { id: string; title: string; type: string }; mailReady: boolean;
  share: null | { url: string; linkRole: ShareRole | null; allowDownload: boolean; allowUpload: boolean; hasPassword: boolean; expiresAt: string | null; openCount: number; lastOpenedAt: string | null; guests: Array<{ id: string; email: string; role: ShareRole; lastSeenAt: string | null }> };
};

/** Things that can be opened from outside. */
export const SHAREABLE = new Set(["note", "file", "folder", "board", "whiteboard", "deck", "grid"]);

function RoleSelect({ value, onChange, type, label, disabled, remove }: { value: ShareRole; onChange: (role: ShareRole | "remove") => void; type: string; label: string; disabled?: boolean; remove?: boolean }) {
  return <ClusterNativeSelect className="shd__role" aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as ShareRole)}>
    <option value="view">Can view</option>{type === "packet" ? null : <option value="comment">Can comment</option>}
    {type === "note" || type === "folder" ? <option value="edit">Can edit notes</option> : null}
    {remove ? <option value="remove">Remove</option> : null}
  </ClusterNativeSelect>;
}

/** Share a Library item with people who don't have a Cluster account. */
export function ShareDialog({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const [state, setState] = useState<Sharing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [emails, setEmails] = useState("");
  const [inviteRole, setInviteRole] = useState<ShareRole>("view");
  const [password, setPassword] = useState<string | null>(null);
  const base = `/api/library/${encodeURIComponent(itemId)}/sharing`;
  const send = async (path = "", method = "GET", body?: object) => {
    setBusy(true);
    try { const next = await api<Sharing>(`${base}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }); setState(next); setError(""); return next; }
    catch (reason) { setError(reason instanceof ApiError ? reason.userMessage : "That didn't save."); return null; }
    finally { setBusy(false); }
  };
  useEffect(() => { void send(); }, [itemId]);
  const share = state?.share, type = state?.item.type || "";
  const save = (body: object) => send("", "PUT", body);
  async function copy() {
    // Copying starts a link for anyone, unless it's already set up for named people.
    const ready = share || (await save({ linkRole: "view" }))?.share;
    if (ready && await copyClusterText(ready.url)) { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }
  }
  async function invite() {
    const list = emails.split(/[\s,;]+/).filter(Boolean);
    if (list.length && await send("/people", "POST", { emails: list, role: inviteRole })) setEmails("");
  }
  const comments = share && [share.linkRole, ...share.guests.map((guest) => guest.role)].some((role) => role === "comment" || role === "edit");
  return <ClusterModal open onClose={onClose} className="modal panel shd" ariaLabel="Share outside the studio">
    <header className="shd__head"><h2>Share {state ? `“${state.item.title}”` : ""}</h2><ClusterIconButton label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    {error ? <p className="shd__error" role="alert">{error}</p> : null}
    {state ? <>
      <form className="shd__invite" onSubmit={(event) => { event.preventDefault(); void invite(); }}>
        <ClusterInput type="text" inputMode="email" aria-label="Email addresses" placeholder={state.mailReady ? "Add people by email" : "Set up mail in Admin to add people"} value={emails} disabled={!state.mailReady} onChange={(event) => setEmails(event.target.value)} />
        {emails.trim() ? <><RoleSelect label="Access for new people" type={type} value={inviteRole} onChange={(role) => { if (role !== "remove") setInviteRole(role); }} /><ClusterButton type="submit" variant="primary" disabled={busy}>Send</ClusterButton></> : null}
      </form>
      <ul className="shd__people">
        {share?.guests.map((guest) => <li key={guest.id}><i><ClusterIcon name="user" /></i><span><strong>{guest.email}</strong><small>{guest.lastSeenAt ? `Opened ${formatRelativeTime(guest.lastSeenAt)}` : "Not opened yet"}</small></span>
          <RoleSelect remove label={`Access for ${guest.email}`} type={type} value={guest.role} disabled={busy} onChange={(role) => void (role === "remove" ? send(`/people/${guest.id}`, "DELETE") : send(`/people/${guest.id}`, "PATCH", { role }))} /></li>)}
        <li><i data-on={share?.linkRole ? true : undefined}><ClusterIcon name={share?.linkRole ? "globe" : "lock"} /></i>
          <ClusterNativeSelect className="shd__who" aria-label="Who can open the link" value={share?.linkRole ? "anyone" : "people"} disabled={busy} onChange={(event) => void save({ linkRole: event.target.value === "anyone" ? "view" : null })}><option value="people">Only people added</option><option value="anyone">Anyone with the link</option></ClusterNativeSelect>
          {share?.linkRole ? <RoleSelect label="Access for the link" type={type} value={share.linkRole} disabled={busy} onChange={(role) => void save({ linkRole: role })} /> : null}</li>
      </ul>
      {share ? <div className="shd__options">
        <ClusterToggle label="Password" checked={share.hasPassword || password !== null} disabled={busy} onCheckedChange={(on) => { if (on) setPassword(""); else { setPassword(null); if (share.hasPassword) void save({ password: null }); } }} />
        {password !== null ? <form onSubmit={(event) => { event.preventDefault(); void save({ password }).then((saved) => { if (saved) setPassword(null); }); }}><ClusterInput autoFocus type="text" autoComplete="off" aria-label="Link password" placeholder="At least 4 characters" value={password} onChange={(event) => setPassword(event.target.value)} /><ClusterButton type="submit" variant="secondary" disabled={busy || password.length < 4}>Set</ClusterButton></form> : null}
        <label className="shd__date"><strong>Ends</strong><ClusterInput type="date" value={share.expiresAt ? localDay(share.expiresAt) : ""} min={localDay(new Date().toISOString())} disabled={busy} onChange={(event) => void save({ expiresAt: event.target.value ? new Date(`${event.target.value}T23:59:59`).toISOString() : null })} /></label>
        {["file", "folder", "note", "packet"].includes(type) ? <ClusterToggle label={type === "note" ? "Allow printing" : "Allow downloads"} checked={share.allowDownload} disabled={busy} onCheckedChange={(allowDownload) => void save({ allowDownload })} /> : null}
        {type === "folder" ? <ClusterToggle label="Allow uploads" checked={share.allowUpload} disabled={busy} onCheckedChange={(allowUpload) => void save({ allowUpload })} /> : null}
      </div> : null}
      {comments ? <p className="shd__note"><ClusterIcon name="comment" />Anyone who can comment sees the comments already there.</p> : null}
      <footer className="shd__foot">
        <ClusterButton variant="primary" disabled={busy} onClick={() => void copy()}><ClusterIcon name={copied ? "check" : "link"} />{copied ? "Copied" : "Copy link"}</ClusterButton>
        {share ? <><ClusterIconButton label="Open the shared page" onClick={() => window.open(share.url, "_blank", "noopener")}><ClusterIcon name="arrow" /></ClusterIconButton>
          <small>{share.openCount ? `Opened ${share.openCount}×` : ""}</small>
          <ClusterButton variant="quiet" disabled={busy} onClick={() => void confirmCluster({ title: "Make a new link?", message: "The current link stops working for everyone.", confirmLabel: "New link" }).then((yes) => { if (yes) void send("/reset", "POST"); })}>New link</ClusterButton>
          <ClusterButton variant="danger" disabled={busy} onClick={() => void confirmCluster({ title: "Stop sharing?", message: "Nobody outside the studio can open this anymore.", confirmLabel: "Stop sharing", tone: "danger" }).then((yes) => { if (yes) void send("", "DELETE"); })}>Stop sharing</ClusterButton></> : null}
      </footer>
    </> : null}
  </ClusterModal>;
}

function localDay(value: string) { const date = new Date(value); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }

export function ShareButton({ itemId }: { itemId: string }) {
  const [open, setOpen] = useState(false);
  return <><ClusterButton variant="primary" size="compact" className="shd__button" aria-label="Share" onClick={() => setOpen(true)}><ClusterIcon name="globe" /><span>Share</span></ClusterButton>{open ? <ShareDialog itemId={itemId} onClose={() => setOpen(false)} /> : null}</>;
}

type Shared = { id: string; item: { id: string; title: string; type: string }; linkRole: ShareRole | null; people: number; hasPassword: boolean; allowUpload: boolean; expiresAt: string | null; lastOpenedAt: string | null; openCount: number; by: string };

/** Admin: who may share outside, and everything that is. */
export function OutsideSharingPanel() {
  const [state, setState] = useState<{ policy: "everyone" | "admins" | "off"; shares: Shared[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = () => api<{ policy: "everyone" | "admins" | "off"; shares: Shared[] }>("/api/admin/sharing").then(setState).catch((reason) => setError(reason instanceof ApiError ? reason.userMessage : "Sharing couldn't be loaded."));
  useEffect(() => { void load(); }, []);
  if (!state) return error ? <p className="psp__muted" role="alert">{error}</p> : null;
  return <section className="psp__site shd-admin">
    <header><strong>Shared outside</strong><ClusterNativeSelect aria-label="Who can share outside the studio" value={state.policy} onChange={(event) => { const policy = event.target.value as typeof state.policy; void api("/api/admin/sharing", { method: "PUT", body: JSON.stringify({ policy }) }).then(load).catch((reason) => setError(reason instanceof ApiError ? reason.userMessage : "Not saved.")); }}>
      <option value="everyone">Anyone who can edit an item</option><option value="admins">Admins only</option><option value="off">Off</option></ClusterNativeSelect></header>
    {error ? <p className="psp__muted" role="alert">{error}</p> : null}
    {state.shares.length ? <ul data-off={state.policy === "off" || undefined}>{state.shares.map((share) => <li key={share.id}><button type="button" onClick={() => setOpen(share.item.id)}>
      <strong>{share.item.title}</strong>
      <small>{[share.by, share.linkRole ? "Anyone with the link" : null, share.people ? `${share.people} ${share.people === 1 ? "person" : "people"}` : null, share.hasPassword ? "Password" : null, share.allowUpload ? "Uploads" : null, share.expiresAt ? `Ends ${new Date(share.expiresAt).toLocaleDateString()}` : null].filter(Boolean).join(" · ")}</small>
      <span>{share.openCount ? `${share.openCount}×` : "Not opened"}</span></button></li>)}</ul> : <p className="psp__muted">Nothing is shared.</p>}
    {open ? <ShareDialog itemId={open} onClose={() => { setOpen(null); void load(); }} /> : null}
  </section>;
}
