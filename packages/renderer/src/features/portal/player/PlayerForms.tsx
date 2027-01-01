import { useEffect, useState } from "react";
import { api } from "../../../core/api";
import { renderMarkdown } from "../../../core/markdown";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { StudioFormRunner, type StudioFormDocument } from "../../studio-systems/StudioFormRunner";
import { proof, rememberTicket, type PortalHome } from "./player-api";
import { LookUp } from "./PlayerPortal";
import { BackButton, Cover, KIND, type Go } from "./player-parts";
import { PlayerSubmit, SentCard, type Sent } from "./PlayerSubmit";

type FormDocument = { open: boolean; title: string; description: string | null; application: boolean; inStudio?: boolean; document: StudioFormDocument | null; join?: { cover: string | null; intro: string; lookingFor: string; nextSteps: string } };

function useForm(key: string) {
  const [form, setForm] = useState<FormDocument | null | undefined>(undefined);
  useEffect(() => { void api<FormDocument>(`/api/portal/public/forms/${encodeURIComponent(key)}`).then(setForm).catch(() => setForm(null)); }, [key]);
  return form;
}

function Answer({ form, base, go }: { form: FormDocument; base: string; go: Go }) {
  const [privacy, setPrivacy] = useState(false), [sent, setSent] = useState<Sent | null>(null), document = form.document;
  if (sent) return <SentCard sent={sent} base={base} go={go} again={() => go("/")} />;
  if (!document) return <p className="pw-empty">{form.application ? "Applications are closed right now." : "This form is closed."}</p>;
  return <div className="pw-card pw-answer">{form.inStudio ? <p className="pw-notice"><ClusterIcon name="users" />You're already in the studio, so this is only a look.</p> : null}<StudioFormRunner drafts={false} showHeading={false} document={document} disabled={form.inStudio} submitLabel={form.application ? "Send application" : "Send"}
    beforeSubmit={form.inStudio ? null : <label className="pw-check"><input type="checkbox" checked={privacy} onChange={(event) => setPrivacy(event.target.checked)} /><span>The studio may keep and use what I wrote here to {form.application ? "review my application" : "handle this form"}.</span></label>}
    submit={async (payload) => {
      if (!privacy) throw new Error("Tick the box above first.");
      const result = await api<{ number?: number; key?: string; confirmationMessage?: string }>(`/api/portal/public/forms/${encodeURIComponent(document.form.key)}`, { method: "POST", body: JSON.stringify({ ...payload, privacyAccepted: true, website: "", ...await proof() }) });
      if (result.number && result.key) {
        const code = `#${String(result.number).padStart(4, "0")}`;
        rememberTicket({ number: result.number, code, key: result.key, title: document.form.title, kind: "application" });
        setSent({ number: result.number, code, key: result.key, visibility: "private", pending: false, title: document.form.title, kind: "application", email: "", failed: [] });
      }
      return result;
    }} /></div>;
}

/** The studio's own application. */
export function JoinPage({ home, base, go }: { home: PortalHome; base: string; go: Go }) {
  const form = useForm("join");
  if (form === undefined) return <p className="pw-empty">Loading…</p>;
  if (!form) return <div className="pw-page pw-page--narrow"><header className="pw-page__head"><BackButton go={go} /><h1>Applications are closed</h1></header><p className="pw-empty">{home.studioName} isn't taking applications right now.</p><Stage go={go} /></div>;
  const join = form.join!;
  return <div className="pw-home">
    <Cover className="pw-hero pw-hero--project" path={join.cover} color={null} width={1920}><BackButton go={go} /><div><h1>Join {home.studioName}</h1>{join.intro ? <p>{join.intro}</p> : null}</div></Cover>
    <div className="pw-columns"><div><h2>{form.title}</h2>{form.description ? <p className="pw-muted">{form.description}</p> : null}<Answer form={form} base={base} go={go} /></div>
      <aside>{join.lookingFor ? <section className="pw-card"><h2>What we look for</h2><div className="pw-md">{renderMarkdown(join.lookingFor)}</div></section> : null}{join.nextSteps ? <section className="pw-card"><h2>What happens next</h2><div className="pw-md">{renderMarkdown(join.nextSteps)}</div></section> : null}<Stage go={go} /></aside></div>
  </div>;
}
const Stage = ({ go }: { go: Go }) => <section className="pw-card"><h2>Applied already?</h2><LookUp go={go} placeholder="#0142-KEY" /></section>;

export function FormPage({ formKey, base, go }: { formKey: string; base: string; go: Go }) {
  const form = useForm(formKey);
  return <div className="pw-page pw-page--narrow"><header className="pw-page__head"><BackButton go={go} /><h1>{form === undefined ? "" : form?.title || "This form isn't open"}</h1></header>
    {form?.description ? <p className="pw-muted">{form.description}</p> : null}{form ? <Answer form={form} base={base} go={go} /> : null}</div>;
}

export function ContactPage({ home, reason, base, go }: { home: PortalHome; reason: string; base: string; go: Go }) {
  const [sent, setSent] = useState<Sent | null>(null);
  return <div className="pw-page pw-page--narrow"><header className="pw-page__head"><BackButton go={go} /><h1>{sent ? "" : KIND.contact!.ask}</h1></header>
    {!home.contact ? <p className="pw-empty">The studio isn't taking messages here.</p> : home.paused ? <p className="pw-empty">{home.paused}</p> : sent ? <SentCard sent={sent} base={base} go={go} again={() => setSent(null)} /> : <>
      {home.contact.replyTime ? <p className="pw-notice"><ClusterIcon name="clock" />{home.contact.replyTime}</p> : null}
      <div className="pw-card"><PlayerSubmit home={home} kinds={["contact"]} kind="contact" reason={home.contact.reasons.find((entry) => entry.key === reason)?.key} onSent={setSent} go={go} /></div></>}
  </div>;
}
