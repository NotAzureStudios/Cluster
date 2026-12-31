import { useEffect, useState } from "react";
import type { ClusterProjectPublicPage } from "@cluster/shared";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterToggle } from "../../components/ClusterToggle";
import { FaqEditor, PictureField, PicturesField, Row, WordsField } from "../portal/portal-editors";
import "../portal/portal-settings.css";

/** What players see about this project on the player portal. */
export function ProjectPublicPage({ projectId, canManage, onChanged }: { projectId: string; canManage: boolean; onChanged: () => void }) {
  const [page, setPage] = useState<ClusterProjectPublicPage | null>(null), [shown, setShown] = useState(false), [saved, setSaved] = useState(""), [link, setLink] = useState({ portalEnabled: false, url: "" }), [status, setStatus] = useState(""), [busy, setBusy] = useState(false);
  const state = JSON.stringify({ page, shown });
  useEffect(() => { void api<{ page: ClusterProjectPublicPage; public: boolean; portalEnabled: boolean; url: string }>(`/api/projects/${projectId}/public-page`).then((value) => { setPage(value.page); setShown(value.public); setLink(value); setSaved(JSON.stringify({ page: value.page, shown: value.public })); }).catch((reason) => setStatus(reason instanceof Error ? reason.message : "It didn't load.")); }, [projectId]);
  if (!page) return <p className="psp__muted">{status || "Loading…"}</p>;
  const set = (patch: Partial<ClusterProjectPublicPage>) => setPage({ ...page, ...patch }), text = (key: "videoUrl" | "buyUrl" | "buyLabel", placeholder: string) => <input value={page[key]} placeholder={placeholder} aria-label={placeholder} maxLength={key === "buyLabel" ? 40 : 500} onChange={(event) => set({ [key]: event.target.value })} />;
  async function save() {
    setBusy(true); setStatus("");
    try { const value = await api<{ page: ClusterProjectPublicPage }>(`/api/projects/${projectId}/public-page`, { method: "PUT", body: JSON.stringify({ ...page, public: shown }) }); setPage(value.page); setSaved(JSON.stringify({ page: value.page, shown })); onChanged(); }
    catch (reason) { setStatus(reason instanceof Error ? reason.message : "Not saved."); } finally { setBusy(false); }
  }
  return <fieldset className="pe pe--page" disabled={!canManage}>
    <header className="pe-head"><ClusterToggle checked={shown} disabled={!canManage} onCheckedChange={setShown} label="Show on the player portal" description={link.portalEnabled ? undefined : "The player portal is off. An admin turns it on in Server settings."} /><span>{status ? <em role="alert">{status}</em> : null}{shown && link.portalEnabled && link.url ? <a href={link.url} target="_blank" rel="noreferrer"><ClusterIcon name="globe" />Open the page</a> : null}<ClusterButton variant="primary" size="compact" busy={busy} disabled={state === saved || !canManage} onClick={() => void save()}>Save</ClusterButton></span></header>
    <Row label="Cover and logo" note={page.coverItemId ? undefined : "Without one, the project's cover"}><PictureField value={page.coverItemId} title="Cover" onChange={(coverItemId) => set({ coverItemId })} /><PictureField value={page.logoItemId} title="Logo" shape="square" onChange={(logoItemId) => set({ logoItemId })} /></Row>
    <Row label="About it" wide><textarea rows={3} maxLength={600} value={page.summary} placeholder="Two or three sentences" onChange={(event) => set({ summary: event.target.value })} /></Row>
    <Row label="Video">{text("videoUrl", "YouTube link")}</Row>
    <Row label="Screenshots" note="Up to 12"><PicturesField value={page.screenshots} max={12} onChange={(screenshots) => set({ screenshots })} /></Row>
    <Row label="Where to get it">{text("buyUrl", "Store link")}{text("buyLabel", "Get it on Steam")}</Row>
    <Row label="Links" wide><div className="pe-links">{page.links.map((entry, index) => <span key={index}><input value={entry.url} placeholder="https://" aria-label="Link" onChange={(event) => set({ links: page.links.map((row, at) => at === index ? { ...row, url: event.target.value } : row) })} /><input value={entry.label} maxLength={40} placeholder="Name (optional)" aria-label="Name" onChange={(event) => set({ links: page.links.map((row, at) => at === index ? { ...row, label: event.target.value } : row) })} /><button type="button" aria-label="Remove" onClick={() => set({ links: page.links.filter((_, at) => at !== index) })}><ClusterIcon name="trash" /></button></span>)}{page.links.length < 12 ? <button type="button" className="pe-add" onClick={() => set({ links: [...page.links, { url: "", label: "" }] })}><ClusterIcon name="plus" />Add a link</button> : null}</div></Row>
    <Row label="People can send">{([["bug", "Bugs"], ["idea", "Ideas"], ["support", "Support"]] as const).map(([key, label]) => <ClusterToggle key={key} checked={page.types[key]} onCheckedChange={(on) => set({ types: { ...page.types, [key]: on } })} label={label} />)}</Row>
    <Row label="Check first" note="Bugs and ideas wait for you before they show"><ClusterToggle checked={page.checkFirst} onCheckedChange={(checkFirst) => set({ checkFirst })} aria-label="Check first" /></Row>
    <Row label="Versions" note="What people pick from when they report a bug" wide><WordsField value={page.versions} placeholder="Add a version" onChange={(versions) => set({ versions })} /></Row>
    <Row label="Platforms" wide><WordsField value={page.platforms} placeholder="Add a platform" onChange={(platforms) => set({ platforms })} /></Row>
    <Row label="Questions" wide><FaqEditor value={page.faq} onChange={(faq) => set({ faq })} /></Row>
  </fieldset>;
}
