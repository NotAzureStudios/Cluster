import { useCallback, useEffect, useMemo, useState } from "react";
import { parseClusterTicketCode } from "@cluster/shared";
import { api } from "../../../core/api";
import { ClusterButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterStudioMark } from "../../../components/ClusterStudioMark";
import type { PortalContext } from "../portal-context";
import { PortalThemeToggle } from "../portal-theme";
import { PlayerHome } from "./PlayerHome";
import { PlayerProject } from "./PlayerProject";
import { PlayerTicket } from "./PlayerTicket";
import { ContactPage, FormPage, JoinPage } from "./PlayerForms";
import { PlayerSubmit, SentCard, type Sent, type SubmitKind } from "./PlayerSubmit";
import { BackButton, KIND, type Go } from "./player-parts";
import { rememberTicket, savedKey, type PortalHome } from "./player-api";
import "./player.css";

/** The player portal: a small public site. No account; a ticket's number
 *  finds it, and its key makes it yours. */
export function PlayerPortal({ context, base, onSignIn }: { context: PortalContext; base: string; onSignIn?: () => void }) {
  const [path, setPath] = useState(() => window.location.pathname.slice(base.length) || "/");
  const [home, setHome] = useState<PortalHome | null>(null), [failed, setFailed] = useState("");
  const load = useCallback(() => api<PortalHome>("/api/portal/public/home").then((value) => { setHome(value); setFailed(""); }).catch((error) => setFailed(error instanceof Error ? error.message : "It didn't load.")), []);
  const go = useCallback<Go>((next) => { window.history.pushState(null, "", `${base}${next}` || "/"); setPath(next.split(/[?#]/)[0] || "/"); window.scrollTo({ top: 0 }); }, [base]);
  useEffect(() => { void load(); const back = () => setPath(window.location.pathname.slice(base.length) || "/"); window.addEventListener("popstate", back); return () => window.removeEventListener("popstate", back); }, [base, load]);
  const [, section = "", id = ""] = path.split("/").map(decodeURIComponent);
  useEffect(() => { if (home) document.title = section === "join" ? `Join ${home.studioName}` : home.studioName; }, [home, section]);

  return <div className="portal pw" data-audience="player">
    <header className="pw-top"><div>
      <button type="button" className="pw-brand" onClick={() => go("/")}><ClusterStudioMark className="portal__brand" studioName={context.studioName} studioLogoUrl={context.studioLogoUrl} /></button>
      <nav>
        {home?.join ? <button type="button" className="pw-pill" aria-current={section === "join" ? "page" : undefined} onClick={() => go("/join")}>Join us</button> : null}
        {home?.contact ? <button type="button" className="pw-top__link" aria-current={section === "contact" ? "page" : undefined} onClick={() => go("/contact")}>Contact</button> : null}
        <PortalThemeToggle />
        {context.user ? <span className="pw-muted">{context.user.name}</span> : onSignIn ? <button type="button" className="portal__theme" aria-label="Sign in" title="Sign in" onClick={onSignIn}><ClusterIcon name="user" /></button> : null}
      </nav>
    </div></header>
    <main>
      {!home ? <p className="pw-empty">{failed ? <>{failed} <button type="button" className="pw-link" onClick={() => void load()}>Try again</button></> : "Loading…"}</p>
        : section === "p" && id ? <PlayerProject key={id} id={id} home={home} base={base} go={go} />
        : section === "t" && id ? <PlayerTicket key={id} number={Number(id)} base={base} go={go} />
        : section === "new" ? <NewTicket key={id} home={home} kind={id} base={base} go={go} />
        : section === "join" ? <JoinPage home={home} base={base} go={go} />
        : section === "f" && id ? <FormPage key={id} formKey={id} base={base} go={go} />
        : section === "contact" ? <ContactPage key={id} home={home} reason={id} base={base} go={go} />
        : section === "chat" ? <ChatLink go={go} />
        : <PlayerHome home={home} base={base} go={go} />}
    </main>
  </div>;
}

function NewTicket({ home, kind, base, go }: { home: PortalHome; kind: string; base: string; go: Go }) {
  const kinds = useMemo(() => (["bug", "idea", "support"] as const).filter((entry) => home.types[entry]), [home]);
  const start = kinds.find((entry) => entry === kind) || kinds[0];
  const [sent, setSent] = useState<Sent | null>(null);
  return <div className="pw-page pw-page--narrow"><header className="pw-page__head"><BackButton go={go} /><h1>{sent ? "" : KIND[start || "support"]!.ask}</h1></header>
    {home.paused ? <p className="pw-empty">{home.paused}</p> : !start ? <p className="pw-empty">Nothing is open right now.</p> : sent ? <SentCard sent={sent} base={base} go={go} again={() => setSent(null)} /> : <div className="pw-card"><PlayerSubmit home={home} kinds={[...kinds] as SubmitKind[]} kind={start} onSent={setSent} go={go} /></div>}
  </div>;
}

/** A contact opened their private link: straight into the chat. */
function ChatLink({ go }: { go: Go }) {
  const [error, setError] = useState("");
  useEffect(() => {
    const token = window.location.hash.slice(1);
    void api<{ number: number; key: string; name: string }>(`/api/portal/public/contact-links/${encodeURIComponent(token)}`, { method: "POST" }).then((value) => {
      rememberTicket({ number: value.number, key: value.key, code: `#${String(value.number).padStart(4, "0")}`, title: "Chat with the studio", kind: "contact" });
      go(`/t/${value.number}`);
    }).catch((reason) => setError(reason instanceof Error ? reason.message : "This link didn't open."));
  }, [go]);
  return <p className="pw-empty">{error || "Opening…"}</p>;
}

/** "#0142" finds a ticket; with its key it opens as yours. */
export function LookUp({ go, placeholder = "#0142 or #0142-KEY", autoFocus = false }: { go: Go; placeholder?: string; autoFocus?: boolean }) {
  const [text, setText] = useState(""), [error, setError] = useState("");
  async function open() {
    // A pasted link works too.
    const link = /\/t\/(\d+)(?:#k=([A-Za-z0-9]+))?/.exec(text), code = link ? { number: Number(link[1]), key: (link[2] || "").toUpperCase() } : parseClusterTicketCode(text);
    if (!code) { setError("Type the number, like #0142."); return; }
    const key = code.key || savedKey(code.number);
    try {
      const ticket = await api<{ code: string; title: string; kind: string; mine: boolean }>(`/api/portal/public/tickets/${code.number}${key ? `?key=${key}` : ""}`);
      if (ticket.mine && key) rememberTicket({ number: code.number, code: ticket.code, key, title: ticket.title, kind: ticket.kind });
      setError(""); go(`/t/${code.number}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't open."); }
  }
  return <form className="pw-look" onSubmit={(event) => { event.preventDefault(); void open(); }}>
    <ClusterIcon name="search" /><input value={text} autoFocus={autoFocus} placeholder={placeholder} aria-label="Ticket number" spellCheck={false} autoCapitalize="characters" onChange={(event) => { setText(event.target.value); setError(""); }} />
    <ClusterButton type="submit" size="compact" variant={text ? "primary" : "quiet"} disabled={!text.trim()}>Open</ClusterButton>
    {error ? <p className="pw-error" role="alert">{error}</p> : null}
  </form>;
}
