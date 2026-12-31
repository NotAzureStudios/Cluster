import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../core/api";
import { formatRelativeTime } from "../../core/format";
import { showToast } from "../../core/toasts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterIcon } from "../../components/ClusterIcon";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { PersonPicture } from "../../components/PersonAvatar";
import { PartIcon, Ring } from "./PacketCover";
import { dueWords, packetApi, type PacketPerson } from "./packet-types";

type Tracking = { parts: Array<{ id: string; title: string; type: string }>; share: { openCount: number; lastOpenedAt: string | null } | null; people: PacketPerson[] };
const GROUPS: Array<{ state: PacketPerson["state"]; label: string }> = [{ state: "late", label: "Late" }, { state: "partway", label: "Partway" }, { state: "waiting", label: "Not started" }, { state: "done", label: "Done" }];

/** Who's done, who's partway and who's late, as faces. */
export function PacketPeople({ id }: { id: string }) {
  const base = packetApi(id);
  const [state, setState] = useState<Tracking | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => api<Tracking>(`${base}/people`).then((next) => { setState(next); setError(""); }).catch((reason) => setError(reason instanceof ApiError ? reason.userMessage : "That couldn't be loaded.")), [base]);
  useEffect(() => { void load(); }, [load]);
  async function remind(userIds?: string[]) {
    setBusy(true);
    try {
      const { sent } = await api<{ sent: number; waiting: number }>(`${base}/remind`, { method: "POST", body: JSON.stringify(userIds ? { userIds } : {}) });
      showToast(sent ? { tone: "success", title: `Reminded ${sent === 1 ? "1 person" : `${sent} people`}` } : { tone: "info", title: "They were reminded less than an hour ago." });
      await load();
    } catch (reason) { setError(reason instanceof ApiError ? reason.userMessage : "That didn't send."); }
    finally { setBusy(false); }
  }
  if (!state) return error ? <p className="pkt-error" role="alert">{error}</p> : null;
  const { people, parts, share } = state, asked = people.filter((person) => person.asked), done = asked.filter((person) => person.state === "done").length, left = asked.length - done, shown = people.find((person) => person.id === open);
  return <div className="pkt-people">
    {error ? <p className="pkt-error" role="alert">{error}</p> : null}
    <header>
      {asked.length ? <Ring done={done} total={asked.length} /> : null}
      <span><strong>{asked.length ? left ? `${left} still to finish` : "Everyone's done" : people.length ? `${people.length} ${people.length === 1 ? "person has" : "people have"} opened it` : "Nobody yet"}</strong>
        {share?.openCount ? <small>Link opened {share.openCount}×{share.lastOpenedAt ? `, last ${formatRelativeTime(share.lastOpenedAt)}` : ""}</small> : null}</span>
      {left ? <ClusterButton variant="primary" disabled={busy} onClick={() => void remind()}><ClusterIcon name="bell" />Remind {left === 1 ? "them" : `all ${left}`}</ClusterButton> : null}
    </header>
    {people.length ? <div className="pkt-people__body" data-open={shown ? true : undefined}>
      <div>{GROUPS.map(({ state: kind, label }) => { const rows = people.filter((person) => person.state === kind); return rows.length ? <section key={kind} data-state={kind}><h2>{label}<small>{rows.length}</small></h2>
        <ul>{rows.map((person) => <li key={person.id}><button type="button" aria-pressed={open === person.id} onClick={() => setOpen(open === person.id ? null : person.id)} onContextMenu={(event) => openClusterMenu(event, person.name, [{ id: "remind", label: "Remind", icon: "bell", disabled: !person.asked || person.state === "done", onSelect: () => void remind([person.id]) }])}>
          <Ring done={person.state === "done" ? 1 : person.done.length} total={person.state === "done" ? 1 : parts.length}><i className="pkt-face"><PersonPicture userId={person.id} name={person.name} /></i></Ring>
          <strong>{person.name}</strong><small>{person.finishedAt ? formatRelativeTime(person.finishedAt) : person.dueAt ? dueWords(person.dueAt) : person.done.length ? `${person.done.length} of ${parts.length}` : person.outside ? "Client" : ""}</small></button></li>)}</ul></section> : null; })}</div>
      {shown ? <aside><header><i className="pkt-face"><PersonPicture userId={shown.id} name={shown.name} /></i><span><strong>{shown.name}</strong><small>{shown.openedAt ? `Opened ${formatRelativeTime(shown.openedAt)}` : "Hasn't opened it"}</small></span></header>
        <ul>{parts.map((part) => { const on = shown.state === "done" || shown.done.includes(part.id); return <li key={part.id} data-done={on || undefined}><i className="pkt-tick" data-on={on || undefined}>{on ? <ClusterIcon name="check" /> : null}</i><span>{part.title}</span><PartIcon part={{ type: part.type, mimeType: null, extension: null }} /></li>; })}</ul>
        {shown.asked && shown.state !== "done" ? <ClusterButton disabled={busy} onClick={() => void remind([shown.id])}><ClusterIcon name="bell" />{shown.remindedAt ? `Reminded ${formatRelativeTime(shown.remindedAt)}` : "Remind"}</ClusterButton> : null}
      </aside> : null}
    </div> : <ClusterEmptyState kind="first-use" icon="users" title="Nobody has opened this yet" />}
  </div>;
}
