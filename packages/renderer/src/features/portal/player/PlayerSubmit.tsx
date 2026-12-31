import { useEffect, useRef, useState } from "react";
import { CLUSTER_TICKET_LIMITS } from "@cluster/shared";
import { api } from "../../../core/api";
import { ClusterButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { proof, readDraft, rememberTicket, saveDraft, sendFiles, voterId, type Draft, type PortalHome, type ProjectPage, type PublicTicket } from "./player-api";
import { CopyButton, FilePicker, KIND, Status, type Go } from "./player-parts";
import { renderMarkdown } from "../../../core/markdown";

export type SubmitKind = "bug" | "idea" | "support" | "contact";
export type Sent = { number: number; code: string; key: string; visibility: string; pending: boolean; title: string; kind: string; email: string; failed: string[] };
const PROMPTS: Record<SubmitKind, { title: string; body: string; tips: string[] }> = {
  bug: { title: "What goes wrong?", body: "What happens, and what should happen instead?", tips: ["What you did just before", "What you expected", "Whether it happens every time"] },
  idea: { title: "Your idea in one line", body: "What would it add or change?", tips: ["What it would let you do", "Where it would show up"] },
  support: { title: "What do you need help with?", body: "Tell us what you tried and what you see", tips: ["Your player name", "Any error message, word for word"] },
  contact: { title: "Subject", body: "Your message", tips: [] },
};

/** One form for everything someone can send. */
export function PlayerSubmit({ home, kinds, kind: start, project: locked, reason: presetReason, onSent, go }: { home: PortalHome; kinds: SubmitKind[]; kind: SubmitKind; project?: ProjectPage | null; reason?: string; onSent: (sent: Sent) => void; go: Go }) {
  const [kind, setKind] = useState<SubmitKind>(start), draftKey = `${kind}.${locked?.id || ""}`;
  const [draft, setDraft] = useState<Draft>(() => readDraft(draftKey));
  const [project, setProject] = useState<ProjectPage | null>(locked || null);
  const [files, setFiles] = useState<File[]>([]);
  const [similar, setSimilar] = useState<{ tickets: PublicTicket[]; faq: Array<{ question: string; answer: string }> }>({ tickets: [], faq: [] });
  const [busy, setBusy] = useState(false), [progress, setProgress] = useState<number | null>(null), [error, setError] = useState(""), [dropping, setDropping] = useState(false);
  const work = useRef<Promise<{ challenge: string; answer: string }> | null>(null);
  const contact = kind === "contact", listed = kind === "bug" || kind === "idea", limit = CLUSTER_TICKET_LIMITS[kind], value = (key: string) => draft[key] || "", projectId = locked?.id || value("projectId");
  const set = (patch: Draft) => setDraft((current) => { const next = { ...current, ...patch }; saveDraft(draftKey, { ...next, trap: "" }); return next; });

  useEffect(() => { setDraft(readDraft(draftKey)); setError(""); }, [draftKey]);
  useEffect(() => { if (!locked && projectId) void api<ProjectPage>(`/api/portal/public/projects/${projectId}`).then(setProject).catch(() => setProject(null)); else if (!locked) setProject(null); }, [projectId, locked]);
  useEffect(() => {
    if (contact || value("title").trim().length < 6) { setSimilar({ tickets: [], faq: [] }); return; }
    const timer = setTimeout(() => void api<typeof similar>(`/api/portal/public/similar?q=${encodeURIComponent(value("title"))}${projectId ? `&projectId=${projectId}` : ""}`).then(setSimilar).catch(() => undefined), 450);
    return () => clearTimeout(timer);
  }, [draft.title, projectId, contact]);

  const reason = value("category") || presetReason || "", needsEmail = contact || (kind === "support" && home.requireSupportEmail), needsProject = kind === "bug" && home.projects.length > 0;
  const missing = contact && !reason ? "Pick what it's about." : needsProject && !projectId ? "Pick the project." : value("title").trim().length < 3 ? "Add a title." : !value("body").trim() ? "Add some details." : contact && !value("name").trim() ? "Add your name." : needsEmail && !/^\S+@\S+\.\S+$/.test(value("email")) ? "Add your email so we can answer." : "";

  async function send() {
    if (busy) return;
    if (missing) { setError(missing); return; }
    setBusy(true); setError("");
    try {
      const payload = { kind, title: value("title").trim(), body: value("body").trim(), projectId, version: value("version"), platform: value("platform"), category: contact ? reason : "", name: contact ? value("name").trim() : "", company: contact ? value("company").trim() : "", email: value("email").trim(), keepPrivate: listed && value("private") === "yes", voter: listed ? voterId() : "", website: value("trap"), files: files.map((file) => ({ name: file.name, type: file.type, size: file.size })) };
      const post = async () => api<any>("/api/portal/public/tickets", { method: "POST", body: JSON.stringify({ ...payload, ...await (work.current || proof()) }) });
      // A form left open for a while needs a fresh check; that happens by itself.
      const result = await post().catch((reason: any) => { if (reason?.status !== 409 || !/check behind/.test(reason.message)) throw reason; work.current = null; return post(); });
      let failed: string[] = [];
      if (result.uploads.length) { setProgress(0); failed = await sendFiles((id, offset) => `/api/portal/public/tickets/${result.number}/files/${id}?offset=${offset}&key=${result.key}`, result.uploads, files, setProgress); }
      if (result.key) rememberTicket({ number: result.number, code: result.code, key: result.key, title: payload.title, kind });
      saveDraft(draftKey, null);
      onSent({ ...result, title: payload.title, email: payload.email, failed });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send. Try again."); }
    finally { work.current = null; setBusy(false); setProgress(null); }
  }

  const version = project?.versions || [], platform = project?.platforms || [];
  return <form className="pw-form" data-dropping={dropping || undefined} onFocus={() => { work.current ||= proof().catch(() => { work.current = null; return { challenge: "", answer: "" }; }); }} onSubmit={(event) => { event.preventDefault(); void send(); }}
    onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDropping(true); } }} onDragLeave={() => setDropping(false)} onDrop={(event) => { event.preventDefault(); setDropping(false); setFiles([...files, ...event.dataTransfer.files].slice(0, 6)); }}>
    {kinds.length > 1 ? <div className="pw-kinds" role="tablist">{kinds.map((entry) => <button key={entry} type="button" role="tab" aria-selected={entry === kind} data-kind={entry} onClick={() => setKind(entry)}><ClusterIcon name={KIND[entry]!.icon} />{KIND[entry]!.label}</button>)}</div> : null}
    {contact ? <><div className="pw-reasons" role="radiogroup" aria-label="What it's about">{home.contact?.reasons.map((entry) => <button key={entry.key} type="button" role="radio" aria-checked={reason === entry.key} onClick={() => set({ category: entry.key })}>{entry.label}</button>)}</div>
      <div className="pw-pair"><label><span>Name</span><input value={value("name")} maxLength={120} autoComplete="name" onChange={(event) => set({ name: event.target.value })} /></label><label><span>Company</span><input value={value("company")} maxLength={120} autoComplete="organization" onChange={(event) => set({ company: event.target.value })} /></label></div></> : null}
    {!contact && !locked && home.projects.length ? <label><span>Project</span><select value={projectId} onChange={(event) => set({ projectId: event.target.value, version: "", platform: "" })}><option value="">{needsProject ? "Pick one" : "None in particular"}</option>{home.projects.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label> : null}
    <label><span>{PROMPTS[kind].title}</span><input value={value("title")} maxLength={CLUSTER_TICKET_LIMITS.title} onChange={(event) => set({ title: event.target.value })} /></label>
    {similar.tickets.length || similar.faq.length ? <div className="pw-similar"><small>Is it one of these?</small>
      {similar.faq.map((entry) => <details key={entry.question}><summary><ClusterIcon name="info" />{entry.question}</summary><div className="pw-md">{renderMarkdown(entry.answer)}</div></details>)}
      {similar.tickets.map((ticket) => <button key={ticket.number} type="button" onClick={() => go(`/t/${ticket.number}`)}><b>{ticket.code}</b><span>{ticket.title}</span><Status ticket={ticket} /></button>)}
    </div> : null}
    <label><span>{PROMPTS[kind].body}<em data-near={value("body").length > limit * .9 || undefined}>{value("body").length > limit * .6 ? `${value("body").length}/${limit}` : ""}</em></span><textarea value={value("body")} rows={6} maxLength={limit} onChange={(event) => set({ body: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} /></label>
    {PROMPTS[kind].tips.length ? <ul className="pw-tips">{PROMPTS[kind].tips.map((tip) => <li key={tip}>{tip}</li>)}</ul> : null}
    {kind === "bug" ? <div className="pw-pair">
      <label><span>Version</span>{version.length ? <select value={value("version")} onChange={(event) => set({ version: event.target.value })}><option value="">Not sure</option>{version.map((entry) => <option key={entry}>{entry}</option>)}</select> : <input value={value("version")} maxLength={40} onChange={(event) => set({ version: event.target.value })} />}</label>
      <label><span>Playing on</span>{platform.length ? <select value={value("platform")} onChange={(event) => set({ platform: event.target.value })}><option value="">Not sure</option>{platform.map((entry) => <option key={entry}>{entry}</option>)}</select> : <input value={value("platform")} maxLength={40} placeholder="PC, console, phone" onChange={(event) => set({ platform: event.target.value })} />}</label>
    </div> : null}
    <label><span>Email{needsEmail ? "" : <i>optional, to hear back</i>}</span><input type="email" value={value("email")} maxLength={200} autoComplete="email" onChange={(event) => set({ email: event.target.value })} /></label>
    <FilePicker files={files} onChange={setFiles} onError={setError} pdf={contact} />
    <label className="pw-trap" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={value("trap")} onChange={(event) => set({ trap: event.target.value })} /></label>
    {listed ? <label className="pw-check"><input type="checkbox" checked={value("private") === "yes"} onChange={(event) => set({ private: event.target.checked ? "yes" : "" })} /><span>Keep it private<small>Otherwise the title and text show in the public list. Pictures never do.</small></span></label> : null}
    {progress !== null ? <div className="pw-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></div> : null}
    {error ? <p className="pw-error" role="alert">{error}</p> : null}
    <footer>{contact && home.types.support ? <button type="button" className="pw-link" onClick={() => go("/new/support")}>Need help with a game?</button> : null}<ClusterButton type="submit" variant="primary" busy={busy}>Send</ClusterButton></footer>
  </form>;
}

/** The number and key, and where to go from here. */
export function SentCard({ sent, base, go, again }: { sent: Sent; base: string; go: Go; again: () => void }) {
  const full = `${sent.code}-${sent.key}`, link = `${window.location.origin}${base}/t/${sent.number}#k=${sent.key}`, state = sent.pending ? "One more step: open the link we just emailed you, and it's sent." : sent.visibility === "held" ? "It shows in the list once the studio has looked at it." : sent.visibility === "public" ? "It's in the public list now." : "";
  return <section className="pw-sent">
    <span className="pw-sent__tick" data-waiting={sent.pending || undefined}><ClusterIcon name={sent.pending ? "mail" : "check"} /></span>
    <h2>{sent.pending ? "Check your email" : "Sent"}</h2>{state ? <p>{state}</p> : null}
    {sent.pending ? null : <><div className="pw-sent__code"><code>{sent.code}<i>-{sent.key}</i></code><CopyButton text={full} label="Copy the number and key" /></div>
      <small>{sent.visibility === "public" ? "Anyone can look up the number. The key is what makes it yours." : "Keep the number and key: together they open it."}{sent.email ? " We emailed you the link." : ""}</small></>}
    {sent.failed.length ? <p className="pw-error">{sent.failed.join(", ")} didn't upload. Open your ticket to add {sent.failed.length > 1 ? "them" : "it"} again.</p> : null}
    <footer>{sent.pending ? null : <><CopyButton text={link} label="Copy a link to it" /><ClusterButton variant="primary" onClick={() => go(`/t/${sent.number}`)}>Open it</ClusterButton></>}<ClusterButton variant="quiet" onClick={again}>Send another</ClusterButton></footer>
  </section>;
}
