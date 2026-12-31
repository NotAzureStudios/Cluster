import { useState } from "react";
import { api, apiErrorPresentation } from "../../../core/api";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { showClusterMenu } from "../../../components/cluster-menu-service";
import { ItemPicker, type PickedItem } from "../../picker";
import { openItemInNewTab } from "../../library/open-item";
import type { ProjectSetupControl } from "../setup/use-project-setup";
import { openCard, type LinkTitles, type StoryScript } from "./story-data";

/** What's linked to a scene, script, character or place: cards and Library files. */
export function StoryLinks({ owner, projectId, links, titles, canEdit, onChanged, onError }: { owner: { scriptId: string } | { entryId: string }; projectId: string; links: StoryScript["links"]; titles: LinkTitles; canEdit: boolean; onChanged: () => void; onError: (message: string) => void }) {
  const [picking, setPicking] = useState(false);
  const known = links.filter((link) => titles[`${link.targetType}:${link.targetId}`]), cards = known.filter((link) => link.targetType === "card");
  // A script's shots can be dozens of cards: past a few they're one button with how many are done.
  const stacked = cards.length > 3, shown = stacked ? known.filter((link) => link.targetType !== "card") : known;
  const titleOf = (link: StoryScript["links"][number]) => titles[`${link.targetType}:${link.targetId}`];
  const unlink = (link: StoryScript["links"][number]) => attempt(() => api(`/api/story-links/${link.id}`, { method: "DELETE" }));
  const attempt = async (work: () => Promise<unknown>) => { try { await work(); onChanged(); } catch (reason) { onError(apiErrorPresentation(reason).message); } };
  const add = (items: PickedItem[]) => { setPicking(false); const wanted = items.filter((item) => item.kind === "card" || item.kind === "library"); if (wanted.length) return attempt(async () => { for (const item of wanted) await api("/api/story-links", { method: "POST", body: JSON.stringify({ ...owner, targetType: item.kind, targetId: item.id }) }); }); };
  return <span className="st-links">
    {stacked ? <span className="st-link"><button type="button" onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); showClusterMenu({ x: box.left, y: box.bottom + 4 }, event.currentTarget, "Cards", cards.map((link) => ({ id: link.id, label: titleOf(link).title, description: titleOf(link).detail, icon: titleOf(link).done ? "check" : "board", onSelect: () => openCard(projectId, titleOf(link).boardId, link.targetId) }))); }}><ClusterIcon name="board" /><span>{cards.length} cards{cards.some((link) => titleOf(link).done) ? `, ${cards.filter((link) => titleOf(link).done).length} done` : ""}</span></button></span> : null}
    {shown.map((link) => { const target = titles[`${link.targetType}:${link.targetId}`]; return <span key={link.id} className="st-link" data-done={target.done || undefined}>
      <button type="button" title={target.detail ? `${target.title}: ${target.detail}` : target.title} onClick={() => { if (link.targetType === "card") openCard(projectId, target.boardId, link.targetId); else openItemInNewTab({ id: link.targetId, type: target.type || "file", title: target.title }); }}>
        <ClusterIcon name={link.targetType === "card" ? target.done ? "check" : "board" : target.image ? "image" : "file"} /><span>{target.title}</span></button>
      {canEdit ? <button type="button" className="st-link__off" aria-label={`Unlink ${target.title}`} title="Unlink" onClick={() => void unlink(link)}><ClusterIcon name="close" /></button> : null}
    </span>; })}
    {canEdit ? <ClusterIconButton size="compact" label="Link a card or file" onClick={() => setPicking(true)}><ClusterIcon name="link" /></ClusterIconButton> : null}
    {picking ? <ItemPicker multiple title="Link a card or file" action="Link" onClose={() => setPicking(false)} onChoose={(items) => void add(items)} /> : null}
  </span>;
}

/** Above the writing: whether it can still change, and asking for its review. */
export function ScriptStatus({ script, setup, canEdit, onChanged, onError }: { script: StoryScript; setup: ProjectSetupControl; canEdit: boolean; onChanged: () => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const review = setup.setup?.reviews.find((entry) => entry.subject === (script.kind === "scene" ? "scene" : "script"));
  const waiting = review?.latest?.status === "waiting" && review.latest.subjectId === script.id;
  const set = async (status: "draft" | "locked") => {
    setBusy(true);
    try { await api(`/api/project-scripts/${script.id}`, { method: "PATCH", body: JSON.stringify({ status }) }); onChanged(); } catch (reason) { onError(apiErrorPresentation(reason).message); }
    setBusy(false);
  };
  const ask = async () => { setBusy(true); if (await setup.run(`/api/projects/${script.projectId}/reviews`, "POST", { key: review!.key, subjectId: script.id })) onChanged(); setBusy(false); };
  return <span className="st-status" data-status={script.status}>
    {script.status === "review" || waiting ? <b><ClusterIcon name="clock" />In review</b> : null}
    {canEdit && script.status === "draft" && !waiting && review ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void ask()}>Ask for review</ClusterButton> : null}
    {canEdit && script.status === "draft" && !waiting ? <ClusterIconButton size="compact" label="Lock this version" disabled={busy} onClick={() => void set("locked")}><ClusterIcon name="lock" /></ClusterIconButton> : null}
    {canEdit && script.status === "locked" ? <ClusterButton size="compact" variant="secondary" title="Unlocks it. The locked version stays in version history." disabled={busy} onClick={() => void set("draft")}>New draft</ClusterButton> : null}
  </span>;
}
