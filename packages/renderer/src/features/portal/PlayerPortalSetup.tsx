import { useEffect, useState } from "react";
import { CLUSTER_CONTACT_REASONS, type ClusterPlayerPortalSettings, type ClusterTicketRoute } from "@cluster/shared";
import { api } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { showToast } from "../../core/toasts";
import { formatRelativeTime } from "../../core/format";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterToggle } from "../../components/ClusterToggle";
import { PortalButtons } from "./PortalButtons";
import { FaqEditor, PictureField, Row, Section, WordsField } from "./portal-editors";

export type PortalForm = { id: string; key: string; title: string; application: boolean };
type Named = { id: string; name: string };
type Block = { id: string; kind: string; label: string; createdAt: string };
type Part = "home" | "buttons" | "tickets" | "join" | "forms" | "contact";
const PARTS: Array<[Part, string]> = [["home", "Home"], ["buttons", "Buttons"], ["tickets", "Tickets"], ["join", "Join us"], ["forms", "Forms"], ["contact", "Contact"]];

/** What the player portal shows and takes. Projects have their own public page in their settings. */
export function PlayerPortalSetup({ value, coverProblem, forms, url, onChange }: { coverProblem: string | null; value: ClusterPlayerPortalSettings; forms: PortalForm[]; url: string; onChange: (value: ClusterPlayerPortalSettings) => void }) {
  const [part, setPart] = useState<Part>("home"), [projects, setProjects] = useState<Array<Named & { isPublic?: boolean; externalName?: string | null }>>([]), [routes, setRoutes] = useState<{ people: Named[]; teams: Named[]; departments: Named[] }>({ people: [], teams: [], departments: [] });
  const set = (patch: Partial<ClusterPlayerPortalSettings>) => onChange({ ...value, ...patch }), copy = (path: string) => () => { void copyClusterText(`${url}${path}`); showToast({ tone: "success", icon: "link", title: "Link copied" }); };
  useEffect(() => { void api<typeof projects>("/api/projects").then((rows) => setProjects((Array.isArray(rows) ? rows : []).filter((row) => row.isPublic))).catch(() => undefined); void api<typeof routes>("/api/studio/tickets-routes").then(setRoutes).catch(() => undefined); }, []);
  const Link = ({ path }: { path: string }) => <button type="button" className="pe-link" title={`Copy ${url}${path}`} onClick={copy(path)}><ClusterIcon name="link" />{path}</button>;
  const route = (key: string, next: string) => { const [kind, id] = next.split(":"); set({ contact: { ...value.contact, reasons: value.contact.reasons.map((reason) => reason.key === key ? { ...reason, route: id ? { kind: kind as ClusterTicketRoute["kind"], id } : null } : reason) } }); };
  return <div className="pe"><div className="pe-tabs" role="tablist">{PARTS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={part === id} onClick={() => setPart(id)}>{label}{(id === "join" && !value.join.enabled) || (id === "contact" && !value.contact.enabled) ? <i>Off</i> : null}</button>)}</div>
    {part === "home" ? <>
      <Row label="Headline"><input value={value.tagline} maxLength={200} placeholder="What you make, in one line" onChange={(event) => set({ tagline: event.target.value })} /></Row>
      <Row label="Up front" note={projects.length ? undefined : "Turn on a project's public page first"}><select value={value.featuredProjectId || ""} onChange={(event) => set({ featuredProjectId: event.target.value || null })}><option value="">The first project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.externalName || project.name}</option>)}</select></Row>
      <Row label="Questions" note="About the studio. Projects have their own." wide><FaqEditor value={value.faq} onChange={(faq) => set({ faq })} /></Row></> : null}
    {part === "buttons" ? <PortalButtons value={value} forms={forms} projects={projects} onChange={(buttons) => set({ buttons })} /> : null}
    {part === "tickets" ? <>
      <Row label="People can send">{([["bug", "Bugs"], ["idea", "Ideas"], ["support", "Support"]] as const).map(([key, label]) => <ClusterToggle key={key} checked={value.types[key]} onCheckedChange={(on) => set({ types: { ...value.types, [key]: on } })} label={label} />)}</Row>
      <Row label="Support needs an email"><ClusterToggle checked={value.requireSupportEmail} onCheckedChange={(requireSupportEmail) => set({ requireSupportEmail })} aria-label="Support needs an email" /></Row>
      <Row label="Follow by email"><ClusterToggle checked={value.follows} onCheckedChange={(follows) => set({ follows })} aria-label="Follow by email" /></Row>
      <Row label="Pause everything" note="Nothing can be sent until you turn it off"><ClusterToggle checked={value.paused} onCheckedChange={(paused) => set({ paused })} aria-label="Pause everything" />{value.paused ? <input value={value.pausedMessage} maxLength={300} placeholder="Tickets are paused right now." aria-label="What people read meanwhile" onChange={(event) => set({ pausedMessage: event.target.value })} /> : null}</Row>
      <Row label="Blocked words" note="A ticket with one waits for you. So do links, emails and phone numbers." wide><WordsField value={value.blockedWords} placeholder="Add a word" onChange={(blockedWords) => set({ blockedWords: blockedWords.map((word) => word.toLowerCase()) })} /></Row>
      <Blocks /></> : null}
    {part === "join" ? <>
      <Row label="Taking applications"><ClusterToggle checked={value.join.enabled} onCheckedChange={(enabled) => set({ join: { ...value.join, enabled, formId: value.join.formId || forms.find((form) => form.application)?.id || forms[0]?.id || null } })} aria-label="Taking applications" /><Link path="/join" /></Row>
      <Row label="Form" note={forms.length ? undefined : "Publish a form in Studio settings first"}><select value={value.join.formId || ""} onChange={(event) => set({ join: { ...value.join, formId: event.target.value || null } })}><option value="">Pick a form</option>{forms.map((form) => <option key={form.id} value={form.id}>{form.title}</option>)}</select></Row>
      <Row label="Only people outside the studio" note="Anyone signed in as studio can look, not apply"><ClusterToggle checked={value.join.outsideOnly} onCheckedChange={(outsideOnly) => set({ join: { ...value.join, outsideOnly } })} aria-label="Only people outside the studio can apply" /></Row>
      <Row label="Cover" note={coverProblem ? `Not showing. ${coverProblem}` : undefined}><PictureField value={value.join.coverItemId} title="Cover for the Join page" onChange={(coverItemId) => set({ join: { ...value.join, coverItemId } })} /></Row>
      {([["intro", "Intro", 3], ["lookingFor", "What we look for", 5], ["nextSteps", "What happens next", 4]] as const).map(([key, label, rows]) => <Row key={key} label={label} wide><textarea rows={rows} value={value.join[key]} maxLength={key === "lookingFor" ? 4000 : 2000} onChange={(event) => set({ join: { ...value.join, [key]: event.target.value } })} /></Row>)}</> : null}
    {part === "forms" ? forms.filter((form) => form.id !== value.join.formId).length ? forms.filter((form) => form.id !== value.join.formId).map((form) => <Row key={form.id} label={form.title}><ClusterToggle checked={value.forms.includes(form.id)} onCheckedChange={(on) => set({ forms: on ? [...value.forms, form.id] : value.forms.filter((id) => id !== form.id) })} aria-label={`Offer ${form.title}`} />{value.forms.includes(form.id) ? <Link path={`/f/${form.key}`} /> : null}</Row>) : <p className="psp__muted">Publish a form in Studio settings, then offer it here.</p> : null}
    {part === "contact" ? <>
      <Row label="Contact form"><ClusterToggle checked={value.contact.enabled} onCheckedChange={(enabled) => set({ contact: { ...value.contact, enabled } })} aria-label="Contact form" /><Link path="/contact" /></Row>
      <Row label="When you answer" note="Shown above the form"><input value={value.contact.replyTime} maxLength={120} placeholder="We usually answer within two days." onChange={(event) => set({ contact: { ...value.contact, replyTime: event.target.value } })} /></Row>
      <Section title="Who gets it">{value.contact.reasons.map((reason) => <Row key={reason.key} label={CLUSTER_CONTACT_REASONS.find((entry) => entry.key === reason.key)!.label}><ClusterToggle checked={reason.enabled} onCheckedChange={(enabled) => set({ contact: { ...value.contact, reasons: value.contact.reasons.map((entry) => entry.key === reason.key ? { ...entry, enabled } : entry) } })} aria-label={`Offer ${reason.key}`} />
        <select value={reason.route ? `${reason.route.kind}:${reason.route.id}` : ""} aria-label="Goes to" disabled={!reason.enabled} onChange={(event) => route(reason.key, event.target.value)}><option value="">Whoever picks it up</option>{([["People", "user", routes.people], ["Teams", "team", routes.teams], ["Departments", "department", routes.departments]] as const).map(([label, kind, rows]) => rows.length ? <optgroup key={kind} label={label}>{rows.map((row) => <option key={row.id} value={`${kind}:${row.id}`}>{row.name}</option>)}</optgroup> : null)}</select>{reason.enabled ? <Link path={`/contact/${reason.key}`} /> : null}</Row>)}</Section></> : null}
  </div>;
}

/** Who can't send anything anymore. Saved right away. */
function Blocks() {
  const [blocks, setBlocks] = useState<Block[]>([]), [text, setText] = useState(""), [error, setError] = useState("");
  const load = () => api<{ blocks: Block[] }>("/api/admin/portal/blocks").then((value) => setBlocks(value.blocks)).catch(() => undefined);
  useEffect(() => { void load(); }, []);
  const add = () => { if (text.trim()) void api("/api/admin/portal/blocks", { method: "POST", body: JSON.stringify({ email: text.trim() }) }).then(() => { setText(""); setError(""); return load(); }).catch((reason) => setError(reason instanceof Error ? reason.message : "Not blocked.")); };
  return <Row label="Blocked people" note="An email, or @domain.com for everyone there" wide><div className="pe-blocks">{blocks.map((block) => <span key={block.id}><ClusterIcon name={block.kind === "email" ? "mail" : "globe"} />{block.label}<small>{formatRelativeTime(block.createdAt)}</small><button type="button" aria-label={`Unblock ${block.label}`} title="Unblock" onClick={() => void api(`/api/admin/portal/blocks/${block.id}`, { method: "DELETE" }).then(load)}><ClusterIcon name="close" /></button></span>)}<input value={text} placeholder="Block an email" aria-label="Block an email" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} onBlur={add} />{error ? <p className="psp__muted" role="alert">{error}</p> : null}</div></Row>;
}
