import { useEffect, useState } from "react";
import type { PacketKind } from "@cluster/shared";
import { api, ApiError } from "../../core/api";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { PacketCover } from "./PacketCover";

type Starter = { key: string; title: string; kind: PacketKind; color: string; parts: Array<{ section?: string; note?: string }> };

/** Start blank, or from one with its pages already laid out. */
export function NewPacket({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [starters, setStarters] = useState<Starter[]>([]), [chosen, setChosen] = useState<string | null>(null), [title, setTitle] = useState(""), [typed, setTyped] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { void api<{ starters: Starter[] }>("/api/packets/starters").then((result) => setStarters(result.starters)).catch(() => undefined); }, []);
  const pick = (starter: Starter | null) => { setChosen(starter?.key || null); if (!typed) setTitle(starter?.title || ""); };
  async function create() {
    setBusy(true); setError("");
    try { onCreated((await api<{ id: string }>("/api/packets", { method: "POST", body: JSON.stringify({ title: title.trim() || "Untitled packet", starter: chosen }) })).id); }
    catch (reason) { setError(reason instanceof ApiError ? reason.userMessage : "That didn't save."); setBusy(false); }
  }
  const starter = starters.find((entry) => entry.key === chosen);
  return <ClusterModal open onClose={onClose} busy={busy} className="modal panel pkt-dialog pkt-new" ariaLabel="New packet">
    <header><h2>New packet</h2><ClusterIconButton label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    {error ? <p className="pkt-error" role="alert">{error}</p> : null}
    <div className="pkt-starters" role="radiogroup" aria-label="Start from">
      <button type="button" role="radio" aria-checked={chosen === null} onClick={() => pick(null)}><span className="pkt-cover" data-blank><ClusterIcon name="plus" /><b>Blank</b></span></button>
      {starters.map((entry) => <button key={entry.key} type="button" role="radio" aria-checked={chosen === entry.key} aria-label={entry.title} onClick={() => pick(entry)}><PacketCover title={entry.title} kind={entry.kind} color={entry.color} /></button>)}
    </div>
    <p className="pkt-new__parts">{starter ? starter.parts.filter((part) => part.note).map((part) => part.note).join(" · ") : "Add notes, files, boards, decks and links as you go."}</p>
    <form onSubmit={(event) => { event.preventDefault(); void create(); }}><ClusterInput autoFocus aria-label="Name" placeholder="Name" maxLength={200} value={title} onChange={(event) => { setTitle(event.target.value); setTyped(Boolean(event.target.value)); }} /><ClusterButton type="submit" variant="primary" disabled={busy}>Create</ClusterButton></form>
  </ClusterModal>;
}
