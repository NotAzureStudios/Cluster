import { useCallback, useEffect, useRef, useState } from "react";
import { clusterTicketCode } from "@cluster/shared";
import { api, API_URL } from "../../../core/api";
import { formatRelativeTime } from "../../../core/format";
import { ClusterButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { confirmCluster } from "../../../components/cluster-dialog-service";
import { isFollowing, proof, rememberFollow, rememberTicket, savedKey, sendFiles, voterId, type TicketMessage, type TicketPage } from "./player-api";
import { BackButton, CopyButton, FilePicker, KIND, Status, type Go } from "./player-parts";

/** One ticket. Everyone sees a public one; its own key adds the chat. */
export function PlayerTicket({ number, base, go }: { number: number; base: string; go: Go }) {
  const [ticket, setTicket] = useState<TicketPage | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [key, setKey] = useState(() => (new URLSearchParams(window.location.hash.slice(1)).get("k") || savedKey(number)).toUpperCase()), [typed, setTyped] = useState("");
  const load = useCallback(async (secret = key) => {
    try {
      const value = await api<TicketPage>(`/api/portal/public/tickets/${number}?${new URLSearchParams({ voter: voterId(), ...(secret ? { key: secret } : {}) })}`);
      setTicket(value); setError("");
      if (value.mine) { setKey(secret); rememberTicket({ number, code: value.code, key: secret, title: value.title, kind: value.kind, seenAt: new Date().toISOString() }); }
      return value;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't open."); return null; }
  }, [number, key]);
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1)), confirm = hash.get("confirm"), follow = hash.get("follow"), unfollow = hash.get("unfollow");
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    void (async () => {
      if (confirm && key) await api(`/api/portal/public/tickets/${number}/confirm`, { method: "POST", body: JSON.stringify({ key, token: confirm }) }).then(() => setNotice("Confirmed. Your message is with the studio.")).catch((reason) => setNotice(reason instanceof Error ? reason.message : "That didn't confirm."));
      if (follow) await api(`/api/portal/public/follows/confirm`, { method: "POST", body: JSON.stringify({ token: follow }) }).then(() => { rememberFollow(number, true); setNotice("You'll get an email when this moves."); }).catch((reason) => setNotice(reason.message));
      if (unfollow) await api(`/api/portal/public/follows/stop`, { method: "POST", body: JSON.stringify({ token: unfollow }) }).then(() => { rememberFollow(number, false); setNotice("No more emails about this one."); }).catch((reason) => setNotice(reason.message));
      await load();
    })();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000);
    return () => window.clearInterval(timer);
  }, [number]);

  if (!ticket) return <div className="pw-page pw-page--narrow"><header className="pw-page__head"><BackButton go={go} /><h1>{clusterTicketCode(number)}</h1></header>
    {error ? <form className="pw-card pw-locked" onSubmit={(event) => { event.preventDefault(); void load(typed.trim().toUpperCase()); }}><ClusterIcon name="lock" /><p>{error}</p><div><input value={typed} placeholder="Key" aria-label="Key" maxLength={12} autoCapitalize="characters" spellCheck={false} onChange={(event) => setTyped(event.target.value)} /><ClusterButton type="submit" variant="primary" disabled={!typed.trim()}>Open</ClusterButton></div></form> : <p className="pw-empty">Loading…</p>}</div>;

  const info = KIND[ticket.kind] || KIND.support!, listed = ticket.kind === "bug" || ticket.kind === "idea", talk = ticket.mine && (ticket.chat || ticket.kind === "contact" || ticket.kind === "application");
  async function vote() { const result = await api<{ votes: number; voted: boolean }>(`/api/portal/public/tickets/${number}/vote`, { method: "POST", body: JSON.stringify({ voter: voterId() }) }).catch((reason) => { setNotice(reason.message); return null; }); if (result && ticket) setTicket({ ...ticket, ...result }); }
  async function withdraw() {
    if (!(await confirmCluster({ title: "Withdraw this?", message: listed ? "It leaves the public list and the studio stops working on it." : "The studio won't answer it anymore.", confirmLabel: "Withdraw", tone: "danger" }))) return;
    await api(`/api/portal/public/tickets/${number}/withdraw`, { method: "POST", body: JSON.stringify({ key }) }).catch((reason) => setNotice(reason.message)); await load();
  }
  const details = [ticket.project?.name, ticket.version, ticket.platform].filter(Boolean);
  return <div className="pw-page">
    <header className="pw-page__head"><BackButton go={go} /><div><small className="pw-kicker" data-kind={ticket.kind}><ClusterIcon name={info.icon} />{info.label}<code>{ticket.code}</code>{ticket.mine && ticket.visibility !== "public" ? <span title="Only you and the studio see this"><ClusterIcon name="lock" />{ticket.visibility === "held" ? "Waiting to show" : "Private"}</span> : null}</small><h1>{ticket.title}</h1></div><Status ticket={ticket} /></header>
    {notice ? <p className="pw-notice" role="status"><ClusterIcon name="info" />{notice}</p> : null}
    {ticket.pending ? <p className="pw-notice"><ClusterIcon name="mail" />Open the link in your email to send this to the studio.</p> : null}
    <div className="pw-ticket">
      <div>
        {listed && !talk ? <article className="pw-card pw-report"><p>{ticket.body || ticket.messages?.[0]?.body}</p>{ticket.messages ? <Files message={ticket.messages[0]!} /> : null}
          {listed && ticket.public ? <button type="button" className="pw-vote" aria-pressed={ticket.voted} onClick={() => void vote()}><ClusterIcon name="chevron-up" />{ticket.kind === "bug" ? "Me too" : "I want this"}<b>{ticket.votes}</b></button> : null}</article> : null}
        {talk ? <Thread ticket={ticket} secret={key} reload={() => load()} /> : ticket.mine && !["closed", "withdrawn", "duplicate"].includes(ticket.status) ? <><Thread ticket={{ ...ticket, messages: ticket.messages?.slice(1) }} secret={key} reload={() => load()} more /></> : null}
      </div>
      <aside>
        {details.length ? <p className="pw-facts">{details.map((entry) => <span key={entry}>{entry}</span>)}</p> : null}
        <ol className="pw-history">{ticket.history.map((entry) => <li key={entry.id} data-type={entry.type}><i /><span>{entry.type === "created" ? "Sent" : entry.type === "status" ? <>{entry.label}{entry.duplicateOf ? <button type="button" className="pw-link" onClick={() => go(`/t/${entry.duplicateOf}`)}>{clusterTicketCode(entry.duplicateOf)}</button> : null}</> : entry.type === "kind" ? `Now ${entry.to?.toLowerCase()}` : entry.type}</span><time>{formatRelativeTime(entry.at)}</time></li>)}</ol>
        {ticket.duplicateOf ? <ClusterButton variant="secondary" size="compact" onClick={() => go(`/t/${ticket.duplicateOf}`)}>Follow {clusterTicketCode(ticket.duplicateOf)}</ClusterButton> : null}
        {ticket.canFollow ? <Follow key={notice} number={number} /> : null}
        {ticket.mine ? <div className="pw-mine"><code>{ticket.code}<i>-{key}</i></code><CopyButton text={`${window.location.origin}${base}/t/${number}#k=${key}`} label="Copy your private link" />{ticket.canWithdraw ? <button type="button" className="pw-link" onClick={() => void withdraw()}>Withdraw</button> : null}</div> : null}
      </aside>
    </div>
  </div>;
}

/** An email when a public ticket moves. The address is confirmed from the email itself. */
function Follow({ number }: { number: number }) {
  const [open, setOpen] = useState(false), [address, setAddress] = useState(""), [busy, setBusy] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState("");
  async function ask() {
    setBusy(true); setError("");
    try { await api(`/api/portal/public/tickets/${number}/follow`, { method: "POST", body: JSON.stringify({ email: address.trim(), ...(await proof()) }) }); setSent(true); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send."); } finally { setBusy(false); }
  }
  if (sent) return <p className="pw-follow__note" role="status"><ClusterIcon name="mail" />Open the link in your email to start.</p>;
  if (isFollowing(number)) return <p className="pw-follow__note"><ClusterIcon name="check" />You follow this by email</p>;
  return open ? <form className="pw-form pw-follow" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
    <input autoFocus type="email" required value={address} maxLength={200} autoComplete="email" placeholder="Your email" aria-label="Your email" onChange={(event) => setAddress(event.target.value)} /><ClusterButton type="submit" variant="primary" size="compact" busy={busy} disabled={!address.trim()}>Follow</ClusterButton>{error ? <p className="pw-error" role="alert">{error}</p> : null}
  </form> : <button type="button" className="pw-vote" onClick={() => setOpen(true)}><ClusterIcon name="bell" />Follow by email</button>;
}

export function Files({ message }: { message: TicketMessage }) {
  if (!message.files.length) return null;
  return <div className="pw-sentfiles">{message.files.map((file) => file.url
    ? file.type.startsWith("image/") ? <a key={file.id} href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><img src={`${API_URL}${file.url}`} alt={file.name} loading="lazy" /></a> : file.type.startsWith("video/") ? <video key={file.id} src={`${API_URL}${file.url}#t=0.1`} controls preload="metadata" playsInline /> : <a key={file.id} className="pw-file" href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><ClusterIcon name="pdf" />{file.name}</a>
    : <span key={file.id} className="pw-file" data-state={file.state} title={file.note || undefined}><ClusterIcon name={file.state === "blocked" ? "warning" : file.state === "ready" ? "check" : "sync"} />{file.name}{file.state === "blocked" ? ` · ${file.note || "refused"}` : file.state === "ready" ? "" : file.state === "checking" ? " · checking" : " · not finished"}</span>)}</div>;
}

function Thread({ ticket, secret, reload, more = false }: { ticket: TicketPage; secret: string; reload: () => Promise<unknown>; more?: boolean }) {
  const [text, setText] = useState(""), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [progress, setProgress] = useState<number | null>(null), [error, setError] = useState("");
  const end = useRef<HTMLDivElement | null>(null), messages = ticket.messages || [], count = messages.length, closed = ["closed", "withdrawn"].includes(ticket.status);
  useEffect(() => { if (!more && count > 3) end.current?.scrollIntoView({ block: "nearest" }); }, [count]);
  async function send() {
    if (busy || (!text.trim() && !files.length)) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ uploads: Array<{ id: string; name: string }> }>(`/api/portal/public/tickets/${ticket.number}/messages`, { method: "POST", body: JSON.stringify({ key: secret, body: text.trim(), files: files.map((file) => ({ name: file.name, type: file.type, size: file.size })) }) });
      const failed = result.uploads.length ? await sendFiles((id, offset) => `/api/portal/public/tickets/${ticket.number}/files/${id}?offset=${offset}&key=${secret}`, result.uploads, files, setProgress) : [];
      if (failed.length) setError(`${failed.join(", ")} didn't upload.`);
      setText(""); setFiles([]); await reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send."); }
    finally { setBusy(false); setProgress(null); }
  }
  return <section className="pw-card pw-thread">
    {messages.map((message) => <article key={message.id} data-from={message.from}><small>{message.from === "studio" ? "Studio" : "You"}<time>{formatRelativeTime(message.at)}</time></small>{message.body ? <p>{message.body}</p> : null}<Files message={message} /></article>)}
    {ticket.kind === "application" && !count ? <p className="pw-empty">Your application is with the studio. Any reply shows here.</p> : null}
    <div ref={end} />
    {closed ? <p className="pw-empty">This one is closed.</p> : <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea value={text} rows={more ? 2 : 3} maxLength={4000} placeholder={more ? "Add something" : "Write a reply"} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
      {progress !== null ? <div className="pw-progress"><i style={{ width: `${progress}%` }} /></div> : null}{error ? <p className="pw-error" role="alert">{error}</p> : null}
      <footer><FilePicker files={files} onChange={setFiles} onError={setError} pdf={ticket.kind === "contact"} /><ClusterButton type="submit" variant="primary" size="compact" busy={busy} disabled={!text.trim() && !files.length}>Send</ClusterButton></footer>
    </form>}
  </section>;
}
