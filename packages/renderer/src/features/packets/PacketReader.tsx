import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, API_URL } from "../../core/api";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { isWide, needsAnswer, PacketPartBody } from "./PacketPartBody";
import { PacketCover, PartIcon, Ring } from "./PacketCover";
import { dueTone, dueWords, type PacketChange, type PacketPart, type PacketReading } from "./packet-types";
import "./packets.css";

const said = (reason: unknown) => reason instanceof ApiError ? reason.userMessage : "That couldn't be opened.";
const CHANGE: Record<PacketChange["kind"], string> = { added: "New", changed: "Changed", removed: "Removed" };
export function Changes({ changes }: { changes: PacketChange[] }) {
  return <ul className="pkt-changes">{changes.map((change, index) => <li key={index} data-kind={change.kind}><b>{CHANGE[change.kind]}</b>{change.title || "Untitled"}</li>)}</ul>;
}

/** Reading a packet: chapters down the side, one part at a time, picking up where you stopped. */
export function PacketReader({ base, onBack, tools, onChanged }: { base: string; onBack?: () => void; tools?: ReactNode; onChanged?: () => void }) {
  const [reading, setReading] = useState<PacketReading | null>(null), [error, setError] = useState("");
  // null is the cover.
  const [at, setAt] = useState<string | null>(null), [ready, setReady] = useState(true), [busy, setBusy] = useState(false), [chapters, setChapters] = useState(false), [celebrate, setCelebrate] = useState(false);
  const page = useRef<HTMLElement | null>(null), memory = `cluster.packet:${base}`;
  const load = useCallback(() => api<PacketReading>(base).then((next) => { setReading(next); setError(""); return next; }).catch((reason) => { setError(said(reason)); return null; }), [base]);
  useEffect(() => { setReading(null); setAt(null); void load(); }, [load]);
  const changed = useRef(onChanged); changed.current = onChanged;
  // The shelf behind this shows progress too.
  useEffect(() => () => changed.current?.(), []);

  const parts = reading?.parts || [], steps = parts.filter((part) => part.kind !== "section");
  const index = steps.findIndex((part) => part.id === at), part = index >= 0 ? steps[index]! : null, done = steps.filter((step) => step.done).length, finished = Boolean(reading?.finishedAt);
  let saved: string | null = reading?.partId || null;
  if (reading && !reading.ticks) try { saved = localStorage.getItem(memory); } catch { saved = null; }
  const resume = steps.find((step) => step.id === saved && !step.done) || steps.find((step) => !step.done) || steps[0], started = done > 0 || Boolean(saved && steps.some((step) => step.id === saved));

  function open(partId: string | null) {
    setAt(partId); setChapters(false); setCelebrate(false);
    const next = steps.find((step) => step.id === partId);
    setReady(!next || !needsAnswer(next) || next.done);
    page.current?.scrollTo({ top: 0 });
    page.current?.focus({ preventScroll: true });
    if (!partId) return;
    if (reading?.ticks) void api(`${base}/place`, { method: "PUT", body: JSON.stringify({ partId }) }).catch(() => undefined);
    else try { localStorage.setItem(memory, partId); } catch { /* starts at the cover next time */ }
  }
  async function tick(target: PacketPart, value: boolean) {
    setBusy(true);
    try {
      const result = await api<{ done: string[]; finishedAt: string | null }>(`${base}/parts/${encodeURIComponent(target.id)}/tick`, { method: "POST", body: JSON.stringify({ done: value }) });
      const ticked = new Set(result.done), just = Boolean(result.finishedAt && !finished);
      setReading((current) => current && { ...current, finishedAt: result.finishedAt, dueAt: result.finishedAt ? null : current.dueAt, parts: current.parts.map((entry) => ({ ...entry, done: ticked.has(entry.id) })) });
      setError("");
      return { ok: true, just };
    } catch (reason) { setError(reason instanceof ApiError ? reason.userMessage : "That didn't save."); return { ok: false, just: false }; }
    finally { setBusy(false); }
  }
  async function next() {
    if (!part) return open(resume?.id || null);
    if (reading?.ticks && !part.done) {
      const result = await tick(part, true);
      if (!result.ok) return;
      if (result.just) { open(null); setCelebrate(true); return; }
    }
    open(steps[index + 1]?.id || null);
  }
  const keys = useRef({ next: () => {}, back: () => {} });
  keys.current = { next: () => open(steps[index + 1]?.id || (index < 0 ? steps[0]?.id || null : at)), back: () => { if (index >= 0) open(steps[index - 1]?.id || null); } };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.target as HTMLElement | null)?.closest?.("input, textarea, select, video, audio, iframe, [contenteditable='true'], [role='dialog'], [role='grid'], [role='menu'], .share-deck")) return;
      // Decks page with these keys themselves.
      if (page.current?.querySelector(".share-deck, .pkt-grid")) return;
      if (event.key === "ArrowRight") keys.current.next(); else if (event.key === "ArrowLeft") keys.current.back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!reading) return <div className="pkt-open" data-state="waiting">{error ? <div className="pkt-body__gone"><ClusterIcon name="lock" /><p>{error}</p>{onBack ? <ClusterButton onClick={onBack}>Back to packets</ClusterButton> : null}</div> : null}</div>;
  const { packet } = reading, section = part ? parts.slice(0, parts.indexOf(part)).reverse().find((entry) => entry.kind === "section") : null, image = packet.cover.image ? `${API_URL}${base}/cover` : null;
  return <div className="pkt-open" data-chapters={chapters || undefined}>
    <aside className="pkt-rail">
      <header>
        {onBack ? <ClusterIconButton size="compact" label="Back to packets" onClick={onBack}><ClusterIcon name="chevron-left" /></ClusterIconButton> : null}
        <button type="button" className="pkt-rail__name" aria-current={part ? undefined : "page"} onClick={() => open(null)}><PacketCover size="small" title={packet.title} kind={packet.kind} color={packet.cover.color} image={image} /><span><strong>{packet.title}</strong><small>{!reading.ticks ? `${steps.length} part${steps.length === 1 ? "" : "s"}` : finished ? "Finished" : `${done} of ${steps.length}`}</small></span></button>
        <ClusterIconButton size="compact" className="pkt-rail__toggle" label={chapters ? "Hide parts" : "Show parts"} onClick={() => setChapters(!chapters)}><ClusterIcon name={chapters ? "chevron-up" : "list"} /></ClusterIconButton>
      </header>
      {reading.ticks ? <i className="pkt-rail__bar" style={{ "--share": steps.length ? done / steps.length : 0 } as React.CSSProperties} /> : null}
      <nav aria-label="Parts">{parts.map((entry) => entry.kind === "section" ? <h3 key={entry.id}>{entry.title}</h3>
        : <button key={entry.id} type="button" aria-current={entry.id === at ? "page" : undefined} data-done={entry.done || undefined} onClick={() => open(entry.id)}>
          {reading.ticks ? <i className="pkt-tick" data-on={entry.done || undefined}>{entry.done ? <ClusterIcon name="check" /> : null}</i> : null}<span>{entry.title}</span><PartIcon part={entry} /></button>)}</nav>
    </aside>
    <main className="pkt-page" ref={page} tabIndex={-1} data-wide={part && isWide(part) ? true : undefined}>
      {tools ? <div className="pkt-tools">{tools}</div> : null}
      {error ? <p className="pkt-error" role="alert">{error}</p> : null}
      {part ? <>
        <header className="pkt-page__head">{section?.title ? <small>{section.title}</small> : null}<h1>{part.title}</h1>{part.note ? <p>{part.note}</p> : null}</header>
        <div className="pkt-body" key={part.id} data-type={part.type}><PacketPartBody base={base} part={part} canDownload={reading.canDownload} canAnswer={reading.ticks} answered={(value) => setReady(value)} onAnswered={() => setReady(true)} /></div>
      </> : <Front reading={reading} image={image} done={done} total={steps.length} celebrate={celebrate} started={started} base={base} onStart={() => open(finished ? steps[0]?.id || null : resume?.id || null)} onOpen={open} />}
    </main>
    {part ? <footer className="pkt-bar">
      <ClusterIconButton label="Back" onClick={() => open(steps[index - 1]?.id || null)}><ClusterIcon name="chevron-left" /></ClusterIconButton>
      <span>{index + 1} / {steps.length}</span>
      {reading.ticks && part.done && !finished ? <ClusterButton variant="quiet" size="compact" disabled={busy} onClick={() => void tick(part, false)}>Not done yet</ClusterButton> : null}
      {reading.ticks && !part.done ? <>
        {steps[index + 1] ? <ClusterButton variant="quiet" onClick={() => open(steps[index + 1]!.id)}>Skip for now</ClusterButton> : null}
        <ClusterButton variant="primary" disabled={busy || !ready} title={ready ? undefined : part.type === "form" ? "Send the form first" : "Accept it first"} onClick={() => void next()}><ClusterIcon name="check" />{done === steps.length - 1 ? "Finish" : "Done"}</ClusterButton>
      </> : <ClusterButton variant="primary" onClick={() => void next()}>{steps[index + 1] ? <>Next<ClusterIcon name="chevron-right" /></> : "Back to the start"}</ClusterButton>}
    </footer> : null}
  </div>;
}

function Front({ reading, image, done, total, started, celebrate, base, onStart, onOpen }: { reading: PacketReading; image: string | null; done: number; total: number; started: boolean; celebrate: boolean; base: string; onStart: () => void; onOpen: (id: string) => void }) {
  const { packet, finishedAt, dueAt, news } = reading;
  return <div className="pkt-front" data-celebrate={celebrate || undefined}>
    <PacketCover title={packet.title} kind={packet.kind} color={packet.cover.color} image={image} />
    <div className="pkt-front__side">
      <h1>{packet.title}</h1>
      {packet.description ? <p className="pkt-front__about">{packet.description}</p> : null}
      <div className="pkt-front__state">
        {reading.ticks ? <Ring done={finishedAt ? total : done} total={total} /> : null}
        <span>{finishedAt ? <><strong>{celebrate ? "That's everything" : "Finished"}</strong><small>{new Date(finishedAt).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })}</small></>
          : <><strong>{!reading.ticks ? `${total} part${total === 1 ? "" : "s"}` : done ? `${total - done} left` : `${total} part${total === 1 ? "" : "s"}`}</strong>{dueAt ? <small data-tone={dueTone(dueAt)}>{dueWords(dueAt)}</small> : reading.required ? <small>Required</small> : null}</>}</span>
        <ClusterButton variant="primary" onClick={onStart}>{finishedAt ? "Read again" : started ? "Continue" : "Start"}<ClusterIcon name="chevron-right" /></ClusterButton>
        {reading.canDownload ? <a className="pkt-file__get" href={`${API_URL}${base}/download`} download title="Download everything"><ClusterIcon name="download" /></a> : null}
      </div>
      {news && (news.note || news.changes.length) ? <section className="pkt-news"><h2>What changed</h2>{news.note ? <p>{news.note}</p> : null}<Changes changes={news.changes} /></section> : null}
      <ol className="pkt-front__parts">{reading.parts.map((part) => part.kind === "section" ? <li key={part.id} data-section><h3>{part.title}</h3></li>
        : <li key={part.id}><button type="button" onClick={() => onOpen(part.id)}><PartIcon part={part} /><span>{part.title}</span>{part.done ? <ClusterIcon name="check" /> : null}</button></li>)}</ol>
    </div>
  </div>;
}
