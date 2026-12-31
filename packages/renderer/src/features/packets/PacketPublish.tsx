import { useEffect, useState } from "react";
import { api, ApiError } from "../../core/api";
import { showToast } from "../../core/toasts";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterTextarea } from "../../components/ClusterNativeControls";
import { ClusterToggle } from "../../components/ClusterToggle";
import { Changes } from "./PacketReader";
import { packetApi, type PacketChange } from "./packet-types";

type Preview = { version: number; problems: Array<{ partId: string; title: string; reason: string }>; changes: PacketChange[]; reordered: boolean; parts: number; readers: number; finished: number };

/** One button to publish, with what's different since last time. */
export function PacketPublish({ id, live, onClose, onDone }: { id: string; live: boolean; onClose: () => void; onDone: () => void }) {
  const base = packetApi(id);
  const [preview, setPreview] = useState<Preview | null>(null), [error, setError] = useState(""), [note, setNote] = useState(""), [again, setAgain] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => { void api<Preview>(`${base}/publish`).then(setPreview).catch((reason) => setError(reason instanceof ApiError ? reason.userMessage : "That couldn't be checked.")); }, [base]);
  async function publish() {
    setBusy(true); setError("");
    try { await api(`${base}/publish`, { method: "POST", body: JSON.stringify({ note, again }) }); showToast({ tone: "success", title: "Published" }); onDone(); }
    catch (reason) { setError(reason instanceof ApiError ? reason.userMessage : "That didn't publish."); setBusy(false); }
  }
  const same = Boolean(live && preview && !preview.changes.length && !preview.reordered), stuck = Boolean(preview?.problems.length || preview && !preview.parts);
  return <ClusterModal open onClose={onClose} busy={busy} className="modal panel pkt-dialog" ariaLabel="Publish">
    <header><h2>{live ? "Publish changes" : "Publish"}</h2><ClusterIconButton label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    {error ? <p className="pkt-error" role="alert">{error}</p> : null}
    {preview ? <>
      {preview.problems.length ? <ul className="pkt-changes" data-problems>{preview.problems.map((problem) => <li key={problem.partId}><ClusterIcon name="warning" /><b>{problem.title}</b>{problem.reason}</li>)}</ul>
        : !preview.parts ? <p>Add something to read first.</p>
          : same ? <p>Nothing has changed since you last published.</p>
            : live ? <>{preview.changes.length ? <Changes changes={preview.changes} /> : <p>The order changed.</p>}
              <ClusterTextarea aria-label="What changed" placeholder="Say what changed (optional)" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
              {preview.finished ? <ClusterToggle checked={again} onCheckedChange={setAgain} label="Ask people to go through what changed" description={`${preview.finished} already finished. Off, they stay finished.`} /> : null}</>
              : <p>{preview.parts} part{preview.parts === 1 ? "" : "s"}, for {preview.readers === 1 ? "1 person" : `${preview.readers} people`}. You can keep editing after; people only see what you publish.</p>}
      <footer><ClusterButton variant="primary" disabled={busy || stuck || same} onClick={() => void publish()}>{busy ? "Publishing…" : "Publish"}</ClusterButton></footer>
    </> : error ? null : <div className="pkt-body__wait" />}
  </ClusterModal>;
}
