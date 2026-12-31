import { useCallback, useDeferredValue, useEffect, useState } from "react";
import { PACKET_KINDS, type PacketKind } from "@cluster/shared";
import { api, ApiError } from "../../core/api";
import { useResourceChangeRefresh } from "../../core/use-resource-change-refresh";
import { showToast } from "../../core/toasts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterStatus } from "../../components/ClusterStatus";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { ShareDialog } from "../sharing/ShareDialog";
import { CLUSTER_AUTHORIZED_PACKET_NAVIGATION_EVENT } from "../workflow/authorized-packet-navigation";
import type { ClusterWorkNavigationTarget } from "../workflow/work-navigation-types";
import { CLUSTER_WORK_PACKET_QUERY_KEY, CLUSTER_WORK_POLICY_QUERY_KEY, readClusterWorkPacketContext, readClusterWorkPolicyContext } from "../workflow/work-navigation";
import { NEW_PACKET_EVENT, takeNewPacket } from "./new-packet";
import { NewPacket } from "./NewPacket";
import { LibraryPacketCover, Ring } from "./PacketCover";
import { PacketEditor } from "./PacketEditor";
import { PacketPeople } from "./PacketPeople";
import { PacketPublish } from "./PacketPublish";
import { PacketReader } from "./PacketReader";
import { PoliciesView, type PolicyEntry } from "./PoliciesView";
import { dueTone, dueWords, KINDS, packetApi, type PacketCard } from "./packet-types";
import "./packets.css";

type Mode = "read" | "edit" | "people";
type Place = { packetId: string; mode: Mode } | { policies: true; policyId: string | null } | null;
const MODES = [{ value: "read" as const, label: "Read" }, { value: "edit" as const, label: "Edit" }, { value: "people" as const, label: "People" }];

/** Refreshing keeps you where you were. */
function remember(place: Place) {
  const url = new URL(window.location.href);
  url.searchParams.delete(CLUSTER_WORK_PACKET_QUERY_KEY); url.searchParams.delete(CLUSTER_WORK_POLICY_QUERY_KEY);
  if (place && "packetId" in place) url.searchParams.set(CLUSTER_WORK_PACKET_QUERY_KEY, place.packetId); else if (place?.policyId) url.searchParams.set(CLUSTER_WORK_POLICY_QUERY_KEY, place.policyId);
  window.history.replaceState(window.history.state, "", url);
}

export default function PacketsPage({ onOpenLibrary }: { onOpenLibrary: (folderId: string) => void }) {
  const [list, setList] = useState<{ packets: PacketCard[]; canCreate: boolean } | null>(null), [error, setError] = useState("");
  const [place, setPlace] = useState<Place>(() => { const packetId = readClusterWorkPacketContext(), policyId = readClusterWorkPolicyContext(); return packetId ? { packetId, mode: "read" } : policyId ? { policies: true, policyId } : null; });
  const [query, setQuery] = useState(""), needle = useDeferredValue(query.trim().toLowerCase()), [kind, setKind] = useState<PacketKind | "">("");
  const [creating, setCreating] = useState(false), [publishing, setPublishing] = useState(false), [sharing, setSharing] = useState<string | null>(null), [policies, setPolicies] = useState<PolicyEntry[]>([]), [turn, setTurn] = useState(0);
  const load = useCallback(() => api<{ packets: PacketCard[]; canCreate: boolean }>("/api/packets").then((next) => { setList(next); setError(""); }).catch((reason) => setError(reason instanceof ApiError ? reason.userMessage : "Packets couldn't be loaded.")), []);
  const loadPolicies = useCallback(() => api<{ policies: PolicyEntry[] }>("/api/studio-policies/required").then((result) => setPolicies(result.policies)).catch(() => undefined), []);
  useEffect(() => { void load(); void loadPolicies(); }, [load, loadPolicies]);
  useResourceChangeRefresh(() => { void load(); void loadPolicies(); }, { kinds: ["packet", "policy"], debounceMs: 400 });
  const go = (next: Place) => { setPlace(next); remember(next); };
  useEffect(() => {
    const onTarget = (event: Event) => { const target = (event as CustomEvent<ClusterWorkNavigationTarget>).detail; if (target?.screen !== "packets") return; if (target.policyId) go({ policies: true, policyId: target.policyId }); else if (target.packetId) go({ packetId: target.packetId, mode: "read" }); };
    const onNew = () => { if (takeNewPacket()) setCreating(true); };
    onNew();
    window.addEventListener(CLUSTER_AUTHORIZED_PACKET_NAVIGATION_EVENT, onTarget); window.addEventListener(NEW_PACKET_EVENT, onNew);
    return () => { window.removeEventListener(CLUSTER_AUTHORIZED_PACKET_NAVIGATION_EVENT, onTarget); window.removeEventListener(NEW_PACKET_EVENT, onNew); };
  }, []);

  const packets = list?.packets || [];
  async function takeDown(packet: PacketCard) {
    if (!(await confirmCluster({ title: `Take down ${packet.title}?`, message: "Nobody can read it until you publish again. Your draft and who's done stay.", confirmLabel: "Take down", tone: "danger" }))) return;
    try { await api(`${packetApi(packet.id)}/publish`, { method: "DELETE" }); } catch (reason) { showToast({ tone: "danger", title: reason instanceof ApiError ? reason.userMessage : "That didn't save." }); }
    setTurn((value) => value + 1); await load();
  }
  async function remove(packet: PacketCard) {
    if (!(await confirmCluster({ title: `Move ${packet.title} to the trash?`, message: "Its folder and everything made in it goes too. You can bring it back from the Library's trash.", confirmLabel: "Move to trash", tone: "danger" }))) return;
    try {
      const { revision } = await api<{ revision: number }>(`/api/library/${encodeURIComponent(packet.id)}`), roots = [{ id: packet.id, revision }];
      const { digest } = await api<{ digest: string }>("/api/library/bulk/hierarchy/lifecycle/preview", { method: "POST", body: JSON.stringify({ roots, action: "trash" }) });
      await api("/api/library/bulk/hierarchy/lifecycle", { method: "POST", body: JSON.stringify({ roots, action: "trash", digest, requestKey: crypto.randomUUID() }) });
      go(null); setList((current) => current && { ...current, packets: current.packets.filter((entry) => entry.id !== packet.id) });
    } catch (reason) { showToast({ tone: "danger", title: reason instanceof ApiError ? reason.userMessage : "That didn't move." }); }
  }
  const menu = (packet: PacketCard): ClusterActionMenuItem[] => [
    { id: "read", label: "Read", icon: "book", disabled: !packet.live, onSelect: () => go({ packetId: packet.id, mode: "read" }) },
    ...(packet.canEdit ? [
      { id: "edit", label: "Edit", icon: "pen", onSelect: () => go({ packetId: packet.id, mode: "edit" }) },
      { id: "people", label: "People", icon: "users", disabled: !packet.live, onSelect: () => go({ packetId: packet.id, mode: "people" }) },
      { id: "share", label: "Share link", icon: "link", separatorBefore: true, onSelect: () => setSharing(packet.id) },
      { id: "folder", label: "Open its folder", icon: "folder", onSelect: () => onOpenLibrary(packet.id) },
      ...(packet.live ? [{ id: "down", label: "Take down", icon: "cloud-off", separatorBefore: true, onSelect: () => void takeDown(packet) }] : []),
      { id: "trash", label: "Move to trash", icon: "trash", danger: true, separatorBefore: !packet.live, onSelect: () => void remove(packet) },
    ] as ClusterActionMenuItem[] : []),
  ];
  const dialogs = <>
    {creating ? <NewPacket onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); go({ packetId: id, mode: "edit" }); void load(); }} /> : null}
    {sharing ? <ShareDialog itemId={sharing} onClose={() => setSharing(null)} /> : null}
  </>;

  if (place && "packetId" in place) {
    const { packetId, mode } = place, packet = packets.find((entry) => entry.id === packetId), back = () => { go(null); void load(); }, shown: Mode = packet && packet.canEdit && !packet.live && mode !== "edit" ? "edit" : mode;
    const tools = packet?.canEdit ? <>
      {packet.live ? <ClusterSegmentedControl label="View" value={shown} onChange={(next) => go({ packetId, mode: next })} options={MODES} /> : <small className="pkt-draft">Not published yet</small>}
      <span />
      <ClusterActionMenu label="More" iconOnly items={menu(packet).filter((item) => !["read", "edit", "people"].includes(item.id))} />
      {shown === "edit" ? <ClusterButton variant="primary" size="compact" onClick={() => setPublishing(true)}>Publish</ClusterButton> : null}
    </> : null;
    return <section className="page pkt" data-open>
      {!list && !error ? null : shown === "edit" && packet?.canEdit ? <PacketEditor key={packetId} id={packetId} onBack={back} onChanged={() => void load()} tools={() => tools} />
        : shown === "people" && packet?.canEdit ? <div className="pkt-open pkt-open--solo"><main className="pkt-page" data-wide tabIndex={-1}><div className="pkt-tools"><ClusterButton size="compact" variant="quiet" aria-label="Back to packets" onClick={back}><ClusterIcon name="chevron-left" />{packet.title}</ClusterButton>{tools}</div><PacketPeople key={turn} id={packetId} /></main></div>
          : <PacketReader key={`${packetId}:${turn}`} base={`${packetApi(packetId)}/read`} onBack={back} onChanged={() => void load()} tools={tools} />}
      {publishing && packet ? <PacketPublish id={packetId} live={packet.live} onClose={() => setPublishing(false)} onDone={() => { setPublishing(false); setTurn((value) => value + 1); void load().then(() => go({ packetId, mode: "read" })); }} /> : null}
      {dialogs}
    </section>;
  }

  const reading = place === null, matches = packets.filter((packet) => (!kind || packet.kind === kind) && (!needle || `${packet.title} ${packet.description}`.toLowerCase().includes(needle)));
  const mine = packets.filter((packet) => packet.needsMe).sort((a, b) => (a.dueAt || "9").localeCompare(b.dueAt || "9")), used = PACKET_KINDS.filter((entry) => packets.some((packet) => packet.kind === entry));
  const unsigned = policies.filter((entry) => !entry.accepted), open = (packet: PacketCard) => go({ packetId: packet.id, mode: packet.live ? "read" : "edit" });
  return <section className="page pkt">
    <ToolPageHeader title="Packets" actions={<>
      {policies.length || !reading ? <ClusterSegmentedControl label="View" value={reading ? "packets" : "policies"} onChange={(next) => go(next === "policies" ? { policies: true, policyId: null } : null)} options={[{ value: "packets", label: "Packets" }, { value: "policies", label: <>Policies{unsigned.length ? <b className="pkt-count">{unsigned.length}</b> : null}</> }]} /> : null}
      {reading ? <ClusterSearchField className="pkt-search" value={query} placeholder="Search" aria-label="Search packets" onChange={(event) => setQuery(event.target.value)} /> : null}
      {reading && list?.canCreate ? <ClusterButton variant="primary" size="compact" onClick={() => setCreating(true)}><ClusterIcon name="plus" />New packet</ClusterButton> : null}
    </>} />
    {!reading ? <PoliciesView policyId={"policyId" in place! ? place.policyId : null} onChanged={() => void loadPolicies()} />
      : !list ? error ? <ClusterEmptyState kind="restricted" title={error} actions={<ClusterButton onClick={() => void load()}>Try again</ClusterButton>} /> : <ClusterStatus state="loading">Loading packets…</ClusterStatus>
        : !packets.length ? <ClusterEmptyState kind="first-use" icon="packet" title="No packets yet" description={list.canCreate ? "Put a guide, a welcome pack or a handoff in one place people can read through." : undefined} actions={list.canCreate ? <ClusterButton variant="primary" onClick={() => setCreating(true)}><ClusterIcon name="plus" />New packet</ClusterButton> : undefined} />
          : <>
            {mine.length && !needle && !kind ? <section className="pkt-mine"><h2>To finish</h2><ul>{mine.map((packet) => <li key={packet.id}><button type="button" onClick={() => open(packet)} onContextMenu={(event) => openClusterMenu(event, packet.title, menu(packet))}>
              <LibraryPacketCover size="small" title={packet.title} kind={packet.kind} color={packet.cover.color} itemId={packet.cover.itemId} />
              <span><strong>{packet.title}</strong><small data-tone={packet.dueAt ? dueTone(packet.dueAt) : undefined}>{packet.dueAt ? dueWords(packet.dueAt) : "Required"}</small><b>{packet.done || packet.openedAt ? "Continue" : "Start"}<ClusterIcon name="chevron-right" /></b></span>
              <Ring done={packet.done} total={packet.partCount} /></button></li>)}</ul></section> : null}
            {used.length > 1 ? <nav className="pkt-kinds" aria-label="Kind"><button type="button" aria-pressed={!kind} onClick={() => setKind("")}>All<small>{packets.length}</small></button>{used.map((entry) => <button key={entry} type="button" aria-pressed={kind === entry} onClick={() => setKind(kind === entry ? "" : entry)}>{KINDS[entry].many}<small>{packets.filter((packet) => packet.kind === entry).length}</small></button>)}</nav> : null}
            {matches.length ? <ul className="pkt-shelf">{matches.map((packet) => <li key={packet.id} onContextMenu={(event) => openClusterMenu(event, packet.title, menu(packet))}>
              <button type="button" className="pkt-card" aria-label={packet.title} onClick={() => open(packet)}>
                <LibraryPacketCover title={packet.title} kind={packet.kind} color={packet.cover.color} itemId={packet.cover.itemId}>{!packet.live ? <em>Draft</em> : packet.edited ? <em>Edited</em> : null}</LibraryPacketCover>
                <i className="pkt-card__bar" data-done={packet.finishedAt ? true : undefined} style={{ "--share": packet.live && packet.partCount ? packet.done / packet.partCount : 0 } as React.CSSProperties} />
                <span className="pkt-card__foot"><span>{packet.finishedAt ? <><ClusterIcon name="check" />Done</> : packet.done ? `${packet.done} of ${packet.partCount}` : `${packet.partCount} part${packet.partCount === 1 ? "" : "s"}`}</span>
                  {packet.link || packet.outside ? <ClusterIcon name={packet.link ? "link" : "globe"} aria-label="Shared outside" /> : null}{packet.people?.total ? <span title={`${packet.people.done} of ${packet.people.total} people are done`}><ClusterIcon name="users" />{packet.people.done}/{packet.people.total}</span> : null}</span>
              </button>
              {packet.canEdit ? <ClusterActionMenu className="pkt-card__more" label={`${packet.title} actions`} iconOnly items={menu(packet)} /> : null}
            </li>)}</ul> : <ClusterEmptyState kind="filtered" compact title="Nothing matches" actions={<ClusterButton size="compact" onClick={() => { setQuery(""); setKind(""); }}>Clear</ClusterButton>} />}
          </>}
    {dialogs}
  </section>;
}
