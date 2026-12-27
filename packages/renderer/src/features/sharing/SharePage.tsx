import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { api, ApiError, API_URL } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { formatRelativeTime } from "../../core/format";
import { renderMarkdown } from "../../core/markdown";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { ClusterStudioMark } from "../../components/ClusterStudioMark";
import { promptCluster } from "../../components/cluster-dialog-service";
import { WhiteboardMini, type WhiteboardDrawing } from "../library/LibraryObjectPreview";
import { CommentComposer, NoteCommentList, type CommentActions } from "../notes/NoteComments";
import { outsideComments, type NoteThread } from "../notes/note-comments";
import { NoteDocument } from "../notes/NoteDocument";
import { DeckShareView } from "../decks/DeckShareView";
import type { DeckDocument } from "@cluster/shared";
import { GridEditor } from "../grids/GridEditor";
import type { GridDocument } from "@cluster/shared";
import { applyPortalTheme, PortalThemeToggle } from "../portal/portal-theme";
import { shareApi, shareFileUrl, shareItemApi, uploadToShare, useShareStream, type LockedShare, type OpenShare, type SharedItem } from "./share-client";
import "../portal/portal.css";
import "../library/library-cards.css";
import "../notes/notes.css";
import "./share-page.css";

const SharePdf = lazy(() => import("./SharePdf"));

type BoardList = { id: string; title: string; color: string | null; cards: Array<{ id: string; title: string; description: string; dueDate: string | null; priority: string | null; color: string | null; done: boolean; checklist: [number, number] }> };
type ItemDetail = { item: SharedItem; items?: SharedItem[]; trail?: Array<{ id: string; title: string }>; whiteboard?: WhiteboardDrawing | null; board?: BoardList[] | null; deck?: DeckDocument | null; grid?: GridDocument | null };

/** The words alone: error codes and request ids mean nothing out here. */
const said = (reason: unknown, fallback: string) => reason instanceof ApiError ? reason.userMessage : reason instanceof Error ? reason.message : fallback;
const bytes = (value: number | null) => { if (!value) return ""; const step = Math.min(4, Math.floor(Math.log(value) / Math.log(1024))); return `${(value / 1024 ** step).toFixed(step > 1 ? 1 : 0)} ${["B", "KB", "MB", "GB", "TB"][step]}`; };
const mediaKind = (item: SharedItem) => { const mime = item.mimeType || ""; return mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : mime === "application/pdf" ? "pdf" : mime.startsWith("text/") || mime === "application/json" ? "text" : "file"; };
const iconOf = (item: SharedItem): ClusterIconName => item.type === "folder" ? "folder" : item.type === "note" ? "note" : item.type === "board" ? "board" : item.type === "whiteboard" ? "whiteboard" : item.type === "deck" ? "pages" : item.type === "grid" ? "grid" : item.type === "link" ? "globe" : ({ image: "image", video: "video", audio: "audio", pdf: "file", text: "text", file: "file" } as const)[mediaKind(item)];
const hashItem = () => /^#([A-Za-z0-9_-]{1,128})$/.exec(window.location.hash)?.[1] || null;

/** What someone outside the studio sees when they open a share link. */
export default function SharePage({ token }: { token: string }) {
  const [share, setShare] = useState<OpenShare | LockedShare | null>(null);
  const [error, setError] = useState("");
  const [itemId, setItemId] = useState(hashItem);
  const base = shareApi(token);
  const load = useCallback(() => api<OpenShare | LockedShare>(base).then((next) => { setShare(next); setError(""); }).catch((reason) => { setShare(null); setError(said(reason, "This link couldn't be opened.")); }), [base]);
  useEffect(() => { applyPortalTheme(); void load(); }, [load]);
  useEffect(() => { const change = () => setItemId(hashItem()); window.addEventListener("hashchange", change); return () => window.removeEventListener("hashchange", change); }, []);
  const title = share?.state === "open" ? share.item.title : "Shared with you";
  useEffect(() => { document.documentElement.style.setProperty("--accent", share?.studio.color || "#57c1ff"); }, [share?.studio.color]);
  useEffect(() => { document.title = share ? `${title} · ${share.studio.name}` : title; }, [title, share?.studio.name]);

  if (error) return <div className="portal portal--notice"><main><h1>This link isn't working</h1><p>{error}</p></main></div>;
  if (!share) return null;
  if (share.state === "locked") return <Locked share={share} base={base} onOpen={load} />;
  return <Opened key={itemId || share.item.id} token={token} share={share} itemId={itemId || share.item.id} reload={load} />;
}

function Locked({ share, base, onOpen }: { share: LockedShare; base: string; onOpen: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = (work: () => Promise<unknown>) => async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try { await work(); } catch (reason) { setError(said(reason, "That didn't work.")); } finally { setBusy(false); }
  };
  const post = (path: string, body: object) => api(`${base}${path}`, { method: "POST", body: JSON.stringify(body) });
  return <div className="portal portal--notice share-lock"><main>
    <ClusterStudioMark className="portal__studio" studioName={share.studio.name} studioLogoUrl={share.studio.logoUrl} />
    <h1>Shared with you</h1>
    {share.needs.password ? <form onSubmit={run(async () => { await post("/unlock", { password }); await onOpen(); })}>
      <ClusterInput autoFocus type="password" aria-label="Password" placeholder="Password" value={password} onChange={(event) => setPassword(event.target.value)} />
      <ClusterButton type="submit" variant="primary" disabled={busy || !password}>Open</ClusterButton>
    </form> : null}
    {share.needs.password && share.needs.email ? <small>or, if you were invited</small> : null}
    {share.needs.email ? code === null ? <form onSubmit={run(async () => { await post("/email", { email }); setCode(""); })}>
      <ClusterInput autoFocus={!share.needs.password} type="email" autoComplete="email" aria-label="Email address" placeholder="Your email" value={email} onChange={(event) => setEmail(event.target.value)} />
      <ClusterButton type="submit" variant={share.needs.password ? "secondary" : "primary"} disabled={busy || !email.includes("@")}>Get a code</ClusterButton>
    </form> : <form onSubmit={run(async () => { await post("/verify", { email, code }); await onOpen(); })}>
      <ClusterInput autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} aria-label="Code" placeholder="6-digit code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} />
      <ClusterButton type="submit" variant="primary" disabled={busy || code.length !== 6}>Open</ClusterButton>
      <button type="button" className="share-lock__again" onClick={() => setCode(null)}>Sent to {email} if it was invited. Change</button>
    </form> : null}
    {error ? <p className="portal__error" role="alert">{error}</p> : null}
  </main></div>;
}

function Opened({ token, share, itemId, reload }: { token: string; share: OpenShare; itemId: string; reload: () => Promise<void> }) {
  const [visitor, setVisitor] = useState(share.visitor);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [error, setError] = useState("");
  const [comments, setComments] = useState(false);
  const base = shareItemApi(token, itemId);
  const root = itemId === share.item.id;
  const load = useCallback(() => api<ItemDetail>(base).then((next) => { setDetail(next); setError(""); }).catch((reason) => setError(said(reason, "That couldn't be opened."))), [base]);
  useEffect(() => { void load(); }, [load]);

  const asking = useRef<Promise<boolean> | null>(null);
  /** Writing needs a name beside it. Asked once, the first time. */
  const needName = () => asking.current ||= (async () => {
    const name = (await promptCluster({ title: "What's your name?", message: "It goes beside what you add.", label: "Name", initialValue: visitor?.name || "", confirmLabel: "Continue" }))?.trim();
    if (!name) return false;
    const result = await api<{ visitor: OpenShare["visitor"] }>(`${shareApi(token)}/visitor`, { method: "PUT", body: JSON.stringify({ name }) });
    setVisitor(result.visitor || { id: "me", name, email: null });
    return true;
  })().finally(() => { asking.current = null; });

  const item = detail?.item || (root ? share.item : null);
  const open = (id: string) => { window.location.hash = id === share.item.id ? "" : id; };
  const download = (target: SharedItem) => { const link = document.createElement("a"); link.href = shareFileUrl(token, target.id, true); link.download = target.title; link.click(); };
  const linkTo = (id: string) => `${window.location.origin}${window.location.pathname}${id === share.item.id ? "" : `#${id}`}`;
  const actions = (target: SharedItem, listed: boolean): ClusterActionMenuItem[] => [
    ...(listed ? [{ id: "open", label: "Open", icon: iconOf(target), onSelect: () => target.externalUrl ? void window.open(target.externalUrl, "_blank", "noopener,noreferrer") : open(target.id) },
      ...(target.externalUrl ? [] : [{ id: "tab", label: "Open in new tab", icon: "arrow", onSelect: () => void window.open(linkTo(target.id), "_blank", "noopener") }])] as ClusterActionMenuItem[] : []),
    ...(target.hasFile && share.canDownload ? [{ id: "download", label: "Download", icon: "download", onSelect: () => download(target) } as ClusterActionMenuItem] : []),
    { id: "copy", label: "Copy link", icon: "link", onSelect: () => void copyClusterText(target.externalUrl || linkTo(target.id)) },
    ...(!listed && share.role !== "view" && target.type !== "note" && target.type !== "folder" ? [{ id: "comments", label: comments ? "Hide comments" : "Comments", icon: "comment", separatorBefore: true, onSelect: () => setComments(!comments) } as ClusterActionMenuItem] : []),
  ];
  const trail = detail?.trail || [];
  const canComment = share.role !== "view" && item && item.type !== "note" && item.type !== "folder";
  return <div className="portal share" data-kind={item?.type}>
    <header className="portal__bar">
      <ClusterStudioMark className="portal__brand" studioName={share.studio.name} studioLogoUrl={share.studio.logoUrl} />
      <nav className="share__trail" aria-label="Where you are">
        {!root && item?.type !== "folder" ? <ClusterIconButton size="compact" label={`Back to ${share.item.title}`} onClick={() => window.history.length > 1 ? window.history.back() : open(share.item.id)}><ClusterIcon name="chevron-left" /></ClusterIconButton> : null}
        {trail.length > 1 ? trail.map((step, index) => <button key={step.id} type="button" aria-current={index === trail.length - 1 ? "page" : undefined} onClick={() => open(step.id)}>{step.title}</button>) : item && item.type !== "note" ? <strong>{item.title}</strong> : null}
      </nav>
      {canComment ? <ClusterIconButton label="Comments" selected={comments} onClick={() => setComments(!comments)}><ClusterIcon name="comment" /></ClusterIconButton> : null}
      {item?.hasFile && share.canDownload ? <ClusterButton size="compact" variant="primary" onClick={() => download(item)}><ClusterIcon name="download" />Download</ClusterButton> : null}
      {visitor?.name ? <button type="button" className="share__me" title="Change your name" onClick={() => void needName().catch(() => undefined)}>{visitor.name}</button> : null}
      <PortalThemeToggle />
    </header>
    {error ? <p className="portal__error share__error" role="alert">{error}</p> : null}
    {item?.type === "note" ? <NoteDocument key={`${itemId}:${share.role}`} id={itemId} canEdit={share.role === "edit"} outside={{ base, role: share.role, visitorId: visitor?.id || null, needName, canDownload: share.canDownload, onAccessChanged: () => void reload() }} className="share__note" />
      : item ? <div className="share__body" data-comments={comments || undefined} onContextMenu={(event) => openClusterMenu(event, item.title, actions(item, false))}>
        <main id="cluster-main-content" tabIndex={-1}>
          {item.type === "folder" ? <Folder base={base} detail={detail} canUpload={share.canUpload} hasName={Boolean(visitor?.name)} needName={needName} onChanged={load} onOpen={(target) => target.externalUrl ? void window.open(target.externalUrl, "_blank", "noopener,noreferrer") : open(target.id)} onMenu={(event, target) => openClusterMenu(event, target.title, actions(target, true))} thumb={(target) => shareFileUrl(token, target.id)} />
            : item.type === "board" ? detail ? <Board lists={detail.board || []} /> : null
            : item.type === "grid" ? detail?.grid ? <GridEditor id={item.id} canEdit={false} readOnlyDoc={detail.grid} className="share__grid" /> : detail ? <p className="portal__empty">Nothing here yet.</p> : null
            : item.type === "whiteboard" ? detail?.whiteboard ? <Whiteboard drawing={detail.whiteboard} /> : detail ? <p className="portal__empty">Nothing here yet.</p> : null
            : item.type === "deck" ? detail?.deck ? <DeckShareView deck={detail.deck} mediaUrl={(media) => `${API_URL}${shareItemApi(token, item.id)}/media/${encodeURIComponent(media)}`} /> : null
            : <FileView item={item} src={shareFileUrl(token, item.id)} canDownload={share.canDownload} />}
        </main>
        {comments && canComment ? <Comments base={base} needName={needName} canResolve={share.role === "edit"} onAccessChanged={reload} onContent={load} /> : null}
      </div> : null}
  </div>;
}

function Folder({ base, detail, canUpload, hasName, needName, onChanged, onOpen, onMenu, thumb }: { base: string; detail: ItemDetail | null; canUpload: boolean; hasName: boolean; needName: () => Promise<boolean>; onChanged: () => void; onOpen: (item: SharedItem) => void; onMenu: (event: React.MouseEvent, item: SharedItem) => void; thumb: (item: SharedItem) => string }) {
  const [uploads, setUploads] = useState<Array<{ key: string; name: string; done: number; error?: string }>>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  async function upload(files: File[]) {
    if (!files.length || (!hasName && !(await needName()))) return;
    const rows = files.map((file, index) => ({ key: `${Date.now()}:${index}`, name: file.name, done: 0 }));
    setUploads((current) => [...current.filter((row) => row.done < 1), ...rows]);
    const set = (key: string, patch: object) => setUploads((current) => current.map((row) => row.key === key ? { ...row, ...patch } : row));
    for (const [index, file] of files.entries()) {
      try { await uploadToShare(base, file, (done) => set(rows[index].key, { done })); set(rows[index].key, { done: 1 }); onChanged(); }
      catch (reason) { set(rows[index].key, { error: said(reason, "Not uploaded.") }); }
    }
  }
  const drop = canUpload ? {
    onDragOver: (event: DragEvent) => { event.preventDefault(); setOver(true); }, onDragLeave: () => setOver(false),
    onDrop: (event: DragEvent) => { event.preventDefault(); setOver(false); void upload([...event.dataTransfer.files]); },
  } : {};
  const items = detail?.items;
  return <div className="share-folder" data-over={over || undefined} {...drop}>
    {canUpload ? <><input ref={input} type="file" multiple hidden onChange={(event) => { void upload([...(event.target.files || [])]); event.target.value = ""; }} /><ClusterButton variant="secondary" onClick={() => input.current?.click()}><ClusterIcon name="upload" />Upload files</ClusterButton></> : null}
    {uploads.length ? <ul className="share-folder__uploads">{uploads.map((row) => <li key={row.key} data-error={row.error ? true : undefined}><span>{row.name}</span><small>{row.error || (row.done >= 1 ? "Uploaded" : `${Math.round(row.done * 100)}%`)}</small><i style={{ transform: `scaleX(${row.error ? 0 : row.done})` }} /></li>)}</ul> : null}
    {items?.length ? <ul className="share-folder__grid">{items.map((entry) => <li key={entry.id}><button type="button" onClick={() => onOpen(entry)} onContextMenu={(event) => onMenu(event, entry)}>
      <span className="share-folder__thumb" data-kind={entry.type}>{entry.hasFile && mediaKind(entry) === "image" ? <img loading="lazy" decoding="async" src={thumb(entry)} alt="" /> : <ClusterIcon name={iconOf(entry)} />}</span>
      <strong title={entry.title}>{entry.title}</strong><small>{[bytes(entry.sizeBytes), formatRelativeTime(entry.updatedAt)].filter(Boolean).join(" · ")}</small>
    </button></li>)}</ul> : items ? <p className="portal__empty">{canUpload ? "Drop files here." : "This folder is empty."}</p> : null}
  </div>;
}

function FileView({ item, src, canDownload }: { item: SharedItem; src: string; canDownload: boolean }) {
  const kind = mediaKind(item);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (kind !== "text") return;
    if ((item.sizeBytes || 0) > 2_000_000) { setFailed(true); return; }
    void fetch(src, { credentials: "include" }).then((response) => response.ok ? response.text() : Promise.reject()).then(setText).catch(() => setFailed(true));
  }, [src, kind]);
  if (!failed && kind === "image") return <img className="share-file__image" src={src} alt={item.title} onError={() => setFailed(true)} />;
  if (!failed && kind === "video") return <video className="share-file__video" src={src} controls playsInline onError={() => setFailed(true)} />;
  if (!failed && kind === "audio") return <audio className="share-file__audio" src={src} controls onError={() => setFailed(true)} />;
  if (!failed && kind === "pdf") return <Suspense fallback={null}><SharePdf src={src} title={item.title} onFailed={() => setFailed(true)} /></Suspense>;
  if (!failed && kind === "text") return text === null ? null : item.extension === "md" ? <article className="share-file__text pj-notes__read">{renderMarkdown(text)}</article> : <pre className="share-file__text">{text}</pre>;
  return <div className="share-file__none"><ClusterIcon name={iconOf(item)} /><strong>{item.title}</strong><p>{canDownload ? "No preview for this kind of file. You can download it." : "No preview for this kind of file."}</p></div>;
}

function Board({ lists }: { lists: BoardList[] }) {
  if (!lists.length) return <p className="portal__empty">Nothing here yet.</p>;
  return <div className="share-board">{lists.map((list) => <section key={list.id} style={{ "--list": list.color || "var(--muted)" } as React.CSSProperties}>
    <header><i /><strong>{list.title}</strong><small>{list.cards.length}</small></header>
    {list.cards.map((card) => <details key={card.id} data-done={card.done || undefined} data-plain={card.description.trim() ? undefined : true}>
      <summary><strong>{card.title}</strong>{card.dueDate || card.checklist[1] || card.priority === "urgent" || card.priority === "high" ? <small>
        {card.dueDate ? <span>{new Date(card.dueDate).toLocaleDateString([], { month: "short", day: "numeric" })}</span> : null}
        {card.checklist[1] ? <span>{card.checklist[0]}/{card.checklist[1]}</span> : null}
        {card.priority === "urgent" || card.priority === "high" ? <em>{card.priority === "urgent" ? "Urgent" : "High"}</em> : null}</small> : null}</summary>
      {card.description.trim() ? <div>{renderMarkdown(card.description)}</div> : null}
    </details>)}
  </section>)}</div>;
}

/** Drag to move around, scroll or pinch to zoom, double-click to fit. */
function Whiteboard({ drawing }: { drawing: WhiteboardDrawing }) {
  const [x, y, w, h] = drawing.bounds, pad = Math.max(w, h, 1) * 0.06;
  const fit = { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
  const [box, setBox] = useState(fit);
  const host = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const scale = () => { const rect = host.current!.getBoundingClientRect(); return Math.max(box.w / rect.width, box.h / rect.height); };
  function zoom(factor: number, clientX: number, clientY: number) {
    const rect = host.current!.getBoundingClientRect(), per = scale();
    // The point under the pointer stays put.
    const px = box.x + box.w / 2 + (clientX - rect.left - rect.width / 2) * per, py = box.y + box.h / 2 + (clientY - rect.top - rect.height / 2) * per;
    const next = Math.max(fit.w / 40, Math.min(fit.w * 3, box.w * factor)), by = next / box.w;
    setBox({ x: px - (px - box.x) * by, y: py - (py - box.y) * by, w: next, h: box.h * by });
  }
  const wheel = useRef(zoom); wheel.current = zoom;
  useEffect(() => {
    const node = host.current!;
    const onWheel = (event: WheelEvent) => { event.preventDefault(); wheel.current(Math.exp(Math.max(-60, Math.min(60, event.deltaY)) / 240), event.clientX, event.clientY); };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);
  return <div ref={host} className="share-whiteboard" style={{ background: drawing.background }} onDoubleClick={() => setBox(fit)}
    onPointerDown={(event) => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); }}
    onPointerMove={(event) => {
      const map = pointers.current, last = map.get(event.pointerId);
      if (!last) return;
      const other = [...map].find(([id]) => id !== event.pointerId)?.[1];
      map.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (other) zoom(Math.hypot(last.x - other.x, last.y - other.y) / Math.max(1, Math.hypot(event.clientX - other.x, event.clientY - other.y)), other.x, other.y);
      else { const per = scale(); setBox({ ...box, x: box.x - (event.clientX - last.x) * per, y: box.y - (event.clientY - last.y) * per }); }
    }}
    onPointerUp={(event) => pointers.current.delete(event.pointerId)} onPointerCancel={(event) => pointers.current.delete(event.pointerId)}>
    <WhiteboardMini preview={drawing} showText viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} />
  </div>;
}

/** Comments on a file, board or whiteboard. Notes have their own, beside the text. */
function Comments({ base, needName, canResolve, onAccessChanged, onContent }: { base: string; needName: () => Promise<boolean>; canResolve: boolean; onAccessChanged: () => Promise<void>; onContent: () => void }) {
  const [store] = useState(() => outsideComments(base));
  const [threads, setThreads] = useState<NoteThread[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const load = () => store.list().then(setThreads).catch((reason) => setError(said(reason, "Comments couldn't be loaded.")));
  useEffect(() => { void load(); }, []);
  useShareStream(base, (event) => { if (event === "comments") { void load(); onContent(); } else if (event === "access") void onAccessChanged(); });
  const change = async (run: () => Promise<unknown>) => {
    try { await run().catch(async (reason) => { if (reason instanceof ApiError && reason.status === 428 && await needName()) return run(); throw reason; }); setError(""); }
    catch (reason) { setError(said(reason, "That didn't save.")); throw reason; }
    finally { void load(); }
  };
  const actions: CommentActions = {
    add: (input) => change(() => store.add(input)), edit: (comment, text) => change(() => store.edit(comment, text)),
    resolve: (thread, resolved) => change(() => store.resolve(thread, resolved)), remove: (comment) => change(() => store.remove(comment)),
  };
  const cards = threads.filter((thread) => !thread.deleted || thread.replies.some((reply) => !reply.deleted)).map((thread) => ({ key: thread.id, thread, suggestion: null }));
  return <aside className="share__comments" aria-label="Comments">
    {error ? <p className="portal__error" role="alert">{error}</p> : null}
    {writing ? <CommentComposer people={[]} placeholder="Comment" submit="Comment" autoFocus onCancel={() => setWriting(false)} onSubmit={async (body) => { await actions.add({ body }); setWriting(false); }} /> : null}
    <NoteCommentList cards={cards} active={active} onActive={setActive} onNew={writing ? undefined : () => setWriting(true)} people={[]} actions={actions} canSettle={false} canResolveAll={canResolve} />
  </aside>;
}
