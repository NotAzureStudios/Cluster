import { useEffect, useRef, useState } from "react";
import type { DeckDocument, GridDocument } from "@cluster/shared";
import { api, ApiError, API_URL } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import { noteFontFamily } from "../../core/note-fonts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { DeckShareView } from "../decks/DeckShareView";
import { GridEditor } from "../grids/GridEditor";
import type { WhiteboardDrawing } from "../library/LibraryObjectPreview";
import { BoardView, bytes, FileView, iconOf, mediaKind, WhiteboardView, type BoardList } from "../sharing/shared-views";
import { StudioFormRunner, type StudioFormDocument } from "../studio-systems/StudioFormRunner";
import { partUrl, type PacketFileEntry, type PacketPart, type PolicyContent } from "./packet-types";

type Content = {
  text?: string; look?: { font: string; size: number } | null; deck?: DeckDocument; grid?: GridDocument; board?: BoardList[] | null; whiteboard?: WhiteboardDrawing | null; files?: PacketFileEntry[];
  policy?: PolicyContent | null; form?: { document: StudioFormDocument | null; submittedAt: string | null };
};
const LOADED = ["note", "deck", "grid", "board", "whiteboard", "folder", "policy", "form"];
/** Takes the whole width rather than a column of reading. */
export const isWide = (part: PacketPart) => ["deck", "grid", "board", "whiteboard"].includes(part.type) || (part.type === "file" && ["pdf", "video"].includes(mediaKind(part)));
/** Something has to be sent or signed before it can be ticked. */
export const needsAnswer = (part: PacketPart) => part.type === "form" || part.type === "policy";

const day = (value: string) => new Date(value).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" });
export function youtubeId(url: string | null) {
  try { const at = new URL(url || ""), host = at.hostname.replace(/^(www|m)\./, ""); const id = host === "youtu.be" ? at.pathname.slice(1) : host === "youtube.com" ? at.searchParams.get("v") || /^\/(?:shorts|embed|live)\/([^/]+)/.exec(at.pathname)?.[1] : null; return id && /^[\w-]{11}$/.test(id) ? id : null; } catch { return null; }
}

/** One part, open right on the page. The same for the studio, clients and links. */
export function PacketPartBody({ base, part, draft = false, canDownload, canAnswer, answered, onAnswered }: {
  base: string; part: PacketPart; draft?: boolean; canDownload: boolean;
  /** Whether forms and policies can be sent from here. */
  canAnswer: boolean; answered?: (ready: boolean) => void; onAnswered?: () => void;
}) {
  const [content, setContent] = useState<Content | null>(null), [error, setError] = useState(""), [again, setAgain] = useState(0);
  const query = draft ? "?draft=1" : "", loads = LOADED.includes(part.type);
  const report = useRef(answered); report.current = answered;
  useEffect(() => {
    if (!loads) return;
    let live = true;
    setError("");
    void api<Content>(`${base}/parts/${encodeURIComponent(part.id)}${query}`).then((next) => {
      if (!live) return;
      setContent(next);
      report.current?.(next.policy ? next.policy.accepted : next.form ? Boolean(next.form.submittedAt) || !next.form.document : true);
    }).catch((reason) => { if (live) setError(reason instanceof ApiError ? reason.userMessage : "That couldn't be opened."); });
    return () => { live = false; };
  }, [base, part.id, query, loads, again]);
  const file = (extra = "") => partUrl(base, part.id, "/file", `?${[draft ? "draft=1" : "", extra].filter(Boolean).join("&")}`);
  const media = (ref: string) => partUrl(base, part.id, `/media/${encodeURIComponent(ref.replace(/^library:/, ""))}`, query);
  const send = (path: "accept" | "form", body: object) => api<{ id?: string }>(`${base}/parts/${encodeURIComponent(part.id)}/${path}`, { method: "POST", body: JSON.stringify(body) });
  const done = () => { setAgain((value) => value + 1); onAnswered?.(); };

  if (error) return <div className="pkt-body__gone"><ClusterIcon name="warning" /><p>{error}</p><ClusterButton size="compact" onClick={() => setAgain((value) => value + 1)}>Try again</ClusterButton></div>;
  if (loads && !content) return <div className="pkt-body__wait" aria-label="Opening" />;
  if (part.type === "note") return content?.text?.trim() ? <article className="pj-notes__read pkt-note" style={content.look ? { fontFamily: noteFontFamily(content.look.font), fontSize: Math.max(14, content.look.size) } : undefined}>{renderMarkdown(content.text, undefined, { mediaUrl: media })}</article> : <p className="pkt-body__empty">This note is empty.</p>;
  if (part.type === "deck") return content?.deck?.slides.length ? <DeckShareView deck={content.deck} mediaUrl={media} /> : <p className="pkt-body__empty">This deck has no slides yet.</p>;
  if (part.type === "grid") return content?.grid ? <GridEditor id={part.id} canEdit={false} readOnlyDoc={content.grid} className="pkt-grid" /> : <Later />;
  if (part.type === "board") return content?.board ? <BoardView lists={content.board} /> : <Later />;
  if (part.type === "whiteboard") return content?.whiteboard ? <WhiteboardView drawing={content.whiteboard} /> : <Later />;
  if (part.type === "folder") return <Files files={content?.files || []} src={(id, download) => file(`file=${id}${download ? "&download=1" : ""}`)} all={draft ? null : `${API_URL}${base}/download?part=${encodeURIComponent(part.id)}`} canDownload={canDownload} />;
  if (part.type === "link") return <LinkCard part={part} />;
  if (part.type === "policy") return content?.policy ? <Policy policy={content.policy} accept={(body) => send("accept", body)} submit={(body) => send("form", body)} canAnswer={canAnswer} onDone={done} /> : <p className="pkt-body__empty">This policy isn't published right now.</p>;
  if (part.type === "form") return content?.form?.document ? content.form.submittedAt
    ? <Sent words={`Sent ${day(content.form.submittedAt)}`} />
    : canAnswer ? <div className="pkt-form"><StudioFormRunner document={content.form.document} drafts={false} showHeading={false} submitLabel="Send" submit={(body) => send("form", body)} onSubmitted={done} /></div>
      : <Questions document={content.form.document} /> : <p className="pkt-body__empty">This form isn't open right now.</p>;
  return <div className="pkt-file" data-kind={mediaKind(part)}><FileView item={part} src={file()} canDownload={canDownload} />{canDownload ? <a className="pkt-file__get" href={file("download=1")} download><ClusterIcon name="download" />Download<small>{bytes(part.sizeBytes)}</small></a> : null}</div>;
}

const Later = () => <p className="pkt-body__empty">This shows up here the next time the packet is published.</p>;
const Sent = ({ words }: { words: string }) => <p className="pkt-sent"><ClusterIcon name="check" />{words}</p>;
/** What a form asks, for whoever is building the packet. */
function Questions({ document }: { document: StudioFormDocument }) {
  const fields = document.version.schema?.fields || [];
  return <ol className="pkt-questions">{fields.map((field) => <li key={field.id}>{field.label}{field.required ? <small>Required</small> : null}</li>)}</ol>;
}

function LinkCard({ part }: { part: PacketPart }) {
  const video = youtubeId(part.url);
  if (video) return <iframe className="pkt-video" src={`https://www.youtube-nocookie.com/embed/${video}`} title={part.title} allow="fullscreen; picture-in-picture" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin" />;
  let host = ""; try { host = new URL(part.url || "").hostname.replace(/^www\./, ""); } catch { /* shown without it */ }
  return <a className="pkt-link" href={part.url || "#"} target="_blank" rel="noreferrer"><i><ClusterIcon name="globe" /></i><span><strong>{part.title}</strong><small>{host}</small></span><ClusterIcon name="arrow" /></a>;
}

function Files({ files, src, all, canDownload }: { files: PacketFileEntry[]; src: (id: string, download: boolean) => string; all: string | null; canDownload: boolean }) {
  if (!files.length) return <p className="pkt-body__empty">This folder is empty.</p>;
  const total = files.reduce((sum, file) => sum + (file.sizeBytes || 0), 0);
  return <div className="pkt-files">
    <header><span>{files.length} file{files.length === 1 ? "" : "s"} · {bytes(total)}</span>{all && canDownload ? <a className="pkt-file__get" href={all} download><ClusterIcon name="download" />Download all</a> : null}</header>
    <ul>{files.map((file) => <li key={file.id}>
      <a href={src(file.id, false)} target="_blank" rel="noreferrer"><span className="pkt-files__thumb">{mediaKind(file) === "image" && (file.sizeBytes || 0) < 12_000_000 ? <img src={src(file.id, false)} alt="" loading="lazy" decoding="async" /> : <ClusterIcon name={iconOf({ type: "file", ...file })} />}</span>
        <span><strong>{file.title}</strong><small>{[file.path.replace(/\/$/, ""), bytes(file.sizeBytes)].filter(Boolean).join(" · ")}</small></span></a>
      {canDownload ? <a className="pkt-files__get" href={src(file.id, true)} download aria-label={`Download ${file.title}`} title="Download"><ClusterIcon name="download" /></a> : null}
    </li>)}</ul>
  </div>;
}

/** The policy, and the way it asks to be accepted. */
export function Policy({ policy, accept: save, submit, canAnswer, onDone }: { policy: PolicyContent; accept: (body: object) => Promise<unknown>; submit: (body: object) => Promise<{ id?: string }>; canAnswer: boolean; onDone: () => void }) {
  const [words, setWords] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function accept(extra: Record<string, unknown> = {}) {
    setBusy(true); setError("");
    try { await save({ mode: policy.mode, ...extra }); onDone(); }
    catch (reason) { setError(reason instanceof ApiError ? reason.userMessage : "That didn't save."); }
    finally { setBusy(false); }
  }
  return <>
    <article className="pj-notes__read pkt-note">{renderMarkdown(policy.text)}</article>
    {policy.mode === "none" ? null : policy.accepted ? <Sent words={`Accepted${policy.acceptedAt ? ` ${day(policy.acceptedAt)}` : ""}`} /> : canAnswer ? <div className="pkt-sign">
      {error ? <p role="alert">{error}</p> : null}
      {policy.mode === "acknowledge" ? <ClusterButton variant="primary" disabled={busy} onClick={() => void accept()}>I accept</ClusterButton>
        : policy.mode === "form" ? policy.formDocument ? <StudioFormRunner document={policy.formDocument} drafts={false} showHeading={false} submitLabel="Send and accept" submit={submit} onSubmitted={(result) => void accept({ formSubmissionId: result.id })} /> : <p>Its form isn't open right now.</p>
          : <form onSubmit={(event) => { event.preventDefault(); if (words.trim()) void accept(policy.mode === "initials" ? { initials: words.trim() } : { signature: words.trim() }); }}>
            <ClusterInput aria-label={policy.mode === "initials" ? "Your initials" : "Your full name"} placeholder={policy.mode === "initials" ? "Your initials" : "Type your full name to sign"} maxLength={policy.mode === "initials" ? 20 : 300} value={words} data-signature={policy.mode === "signature" || undefined} onChange={(event) => setWords(event.target.value)} />
            <ClusterButton type="submit" variant="primary" disabled={busy || !words.trim()}>{policy.mode === "initials" ? "Accept" : "Sign"}</ClusterButton>
          </form>}
    </div> : null}
  </>;
}
