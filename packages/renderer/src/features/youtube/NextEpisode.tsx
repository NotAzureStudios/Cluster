import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { createProject } from "../projects/project-create";
import { problem, send, type Idea, type Series } from "./channel-data";
import { localInput } from "./youtube-types";

type Next = { seriesId: string; series: string; episode: number; name: string; channelId: string | null; about: { id: string; name: string } | null; plannedAt: string | null; projectType: string | null; color: string | null; departmentId: string | null; copyFromProjectId: string | null; leadId: string | null };

/** The next project in a series, or one from an idea: numbered, dated and set up like the last. */
export function NextEpisodeDialog({ channelId, series, all, idea, currentUserId, onClose, onMade }: { channelId: string; series: Series | null; all: Series[]; idea?: Idea | null; currentUserId: string; onClose: () => void; onMade: (projectId: string) => void }) {
  const [seriesId, setSeriesId] = useState(series?.id || ""), [next, setNext] = useState<Next | null>(null), [name, setName] = useState(idea?.title || ""), [episode, setEpisode] = useState(""), [when, setWhen] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    if (!seriesId) { setNext(null); setEpisode(""); return; }
    let live = true;
    api<{ next: Next }>(`/api/youtube/series/${seriesId}/next`).then((result) => { if (!live) return; setNext(result.next); setEpisode(String(result.next.episode)); setWhen(localInput(result.next.plannedAt)); setName((current) => current || result.next.name); }).catch((cause) => { if (live) setError(problem(cause)); });
    return () => { live = false; };
  }, [seriesId]);
  async function make() {
    setBusy(true); setError("");
    try {
      const projectId = await createProject({ name: name.trim(), leadId: next?.leadId || currentUserId, channelId, seriesId: seriesId || null, episode: episode ? Number(episode) : null, aboutProjectId: next?.about?.id || null, plannedAt: when ? new Date(when).toISOString() : null, projectType: next?.projectType || "video", ...(next?.color ? { color: next.color } : {}), departmentIds: next?.departmentId ? [next.departmentId] : [], copyFromProjectId: next?.copyFromProjectId || null, description: idea?.source === "comment" ? `From a comment by ${idea.sourceBy || "a viewer"}: ${idea.sourceText}` : idea?.note || null });
      if (idea) await send(`/api/youtube/ideas/${idea.id}`, "PATCH", { projectId }).catch(() => undefined);
      onMade(projectId);
    } catch (cause) { setError(problem(cause)); setBusy(false); }
  }
  return <ClusterModal open onClose={onClose} busy={busy} className="yt-dialog yt-dialog--small" ariaLabel="New video project">
    <header><h2>{series ? `Next in ${series.name}` : "New video project"}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <form className="yt__details" id="next-episode" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void make(); }}><label><span>Name</span><ClusterTextInput autoFocus value={name} maxLength={120} onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)} /></label>
      {series ? null : <div className="yt__field"><span>Series</span><ClusterSelect ariaLabel="Series" value={seriesId} onChange={setSeriesId} options={[{ value: "", label: "None" }, ...all.map((entry) => ({ value: entry.id, label: entry.name }))]} /></div>}
      <div className="ch-half">{seriesId ? <label><span>Episode</span><ClusterTextInput type="number" min={0} value={episode} onChange={(event) => setEpisode(event.target.value)} /></label> : null}<label><span>Goes out</span><ClusterTextInput type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} /></label></div></form>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <footer><ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" type="submit" form="next-episode" busy={busy} disabled={!name.trim()}>Create</ClusterButton></footer>
  </ClusterModal>;
}
