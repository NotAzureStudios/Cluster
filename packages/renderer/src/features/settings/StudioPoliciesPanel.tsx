import { useEffect, useState } from "react";
import type { StudioAudience } from "@cluster/shared";
import { api, apiErrorText, queryApi } from "../../core/api";
import { compactDateTime } from "../../core/date-time";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect, ClusterTextarea } from "../../components/ClusterNativeControls";
import { ClusterSettingsRow } from "../../components/ClusterSettingsPrimitives";
import { ClusterToggle } from "../../components/ClusterToggle";
import { RequestErrorState } from "../../components/RequestState";
import { SettingsStateChip } from "../../components/SettingsStateChip";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { useUnsavedChangesGuard } from "../../components/useUnsavedChangesGuard";
import { StudioAudiencePicker } from "../studio-systems/StudioAudiencePicker";
import "./settings-pages.css";

type Version = { id: string; version: number; versionLabel: string; status: string; bodyMarkdown: string; acceptanceMode: string; publishedAt?: string | null; formVersionId?: string | null; accepted: number };
type Policy = { id: string; title: string; audience: StudioAudience; requiredForAccess: boolean; recordAcceptance: boolean; status: string; versions?: Version[] };
type Form = { id: string; title: string; versions?: Array<{ id: string; version: number; status: string }> };
type Draft = { label: string; body: string; mode: string; formVersionId: string };

const MODES: Array<[string, string]> = [["none", "Nothing, just read it"], ["acknowledge", "Tick a box"], ["initials", "Type initials"], ["signature", "Sign it"], ["form", "Fill in a form"]];
const slug = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90) || "policy";
const live = (policy: Policy) => policy.versions?.find((version) => version.status === "published") || null;
/** "1.3" → "1.4"; anything else gets a number on the end. */
const nextLabel = (label?: string) => !label ? "1.0" : /\d+$/.test(label) ? label.replace(/\d+$/, (digits) => String(Number(digits) + 1)) : `${label} 2`;
const draftFrom = (policy: Policy | null): Draft => { const version = policy && live(policy); return { label: nextLabel(policy?.versions?.[0]?.versionLabel), body: version?.bodyMarkdown || "", mode: version?.acceptanceMode || "acknowledge", formVersionId: version?.formVersionId || "" }; };

/** Studio policies: what people read and agree to, who it's for, and who has. */
export function StudioPoliciesPanel() {
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [forms, setForms] = useState<Form[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [openId, setOpenId] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [title, setTitle] = useState("");
  const [audience, setAudience] = useState<StudioAudience>({ mode: "all", targets: [] });
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    try {
      const [list, formList] = await Promise.all([api<{ policies: Policy[] }>("/api/studio-systems/policies"), queryApi<{ forms: Form[] }>("/api/studio-systems/forms", { staleMs: 30_000, tags: ["studio-systems", "forms"] })]);
      setPolicies(list.policies); setForms(formList.forms || []); setLoadError(null);
      return list.policies;
    } catch (reason) { setLoadError(reason); return null; }
  }
  useEffect(() => { void load().then((list) => { const first = list?.find((policy) => policy.status !== "archived"); if (first) open(first); }); }, []);

  const policy = policies?.find((item) => item.id === openId) || null, version = policy && live(policy);
  const start = draftFrom(policy), dirty = Boolean(draft && (draft.body !== start.body || draft.mode !== start.mode || draft.formVersionId !== start.formVersionId));
  const { confirmDiscard } = useUnsavedChangesGuard({ dirty, message: "This version isn't published. Leave it and lose the changes?" });
  function open(next: Policy) { setOpenId(next.id); setTitle(next.title); setAudience(next.audience); setDraft(live(next) ? null : draftFrom(next)); setError(""); }

  async function run(work: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await work(); return await load(); } catch (reason) { setError(apiErrorText(reason)); return null; } finally { setBusy(false); }
  }
  const change = (values: Record<string, unknown>) => policy && run(() => api(`/api/studio-systems/policies/${policy.id}`, { method: "PATCH", body: JSON.stringify(values) }));
  async function create() {
    if (!await confirmDiscard()) return;
    let id = "";
    const list = await run(async () => { id = (await api<Policy>("/api/studio-systems/policies", { method: "POST", body: JSON.stringify({ title: "New policy", key: `${slug("New policy")}-${Date.now().toString(36)}` }) })).id; });
    const made = list?.find((item) => item.id === id);
    if (made) open(made);
  }
  async function publish() {
    if (!policy || !draft) return;
    if (version && !await confirmCluster({ title: `Publish ${draft.label}?`, message: draft.mode === "none" ? "It replaces the version people see now." : "Everyone it's for is asked to agree again. What they agreed to before is kept.", confirmLabel: "Publish" })) return;
    if (await run(() => api(`/api/studio-systems/policies/${policy.id}/versions`, { method: "POST", body: JSON.stringify({ versionLabel: draft.label.trim(), bodyMarkdown: draft.body, acceptanceMode: draft.mode, formVersionId: draft.mode === "form" ? draft.formVersionId : null, publish: true }) }))) setDraft(null);
  }

  if (!policies) return loadError ? <RequestErrorState error={loadError} title="Policies couldn't be loaded" onRetry={() => void load()} /> : <p className="sp-note">Loading…</p>;
  const shown = policies.filter((item) => showArchived || item.status !== "archived"), archived = policies.length - policies.filter((item) => item.status !== "archived").length;
  const published = forms.flatMap((form) => (form.versions || []).filter((item) => item.status === "published").slice(0, 1).map((item) => ({ id: item.id, label: form.title })));
  if (!policies.length) return <ClusterEmptyState kind="first-use" title="No policies yet" description="Write one, choose who it's for, and see who has agreed." actions={<ClusterButton variant="primary" busy={busy} onClick={() => void create()}><ClusterIcon name="plus" />New policy</ClusterButton>} />;

  return <div className="sp-split">
    <section className="sp-card" aria-label="Policies">
      <header><h2>Policies</h2><ClusterButton type="button" size="compact" variant="primary" disabled={busy} onClick={() => void create()}><ClusterIcon name="plus" />New</ClusterButton></header>
      <ul className="sp-list">{shown.map((item) => { const now = live(item); return <li key={item.id}><button type="button" aria-pressed={item.id === openId} onClick={() => { void confirmDiscard().then((ok) => { if (ok) open(item); }); }}>
        <b>{item.title}</b>{item.requiredForAccess ? <ClusterIcon name="lock" aria-label="Needed for access" /> : <span />}
        <small>{item.status === "archived" ? "Archived" : now ? now.acceptanceMode === "none" ? now.versionLabel : `${now.versionLabel} · ${now.accepted} agreed` : "Not published"}</small>
      </button></li>; })}</ul>
      {archived ? <ClusterButton type="button" size="compact" variant="quiet" onClick={() => setShowArchived((on) => !on)}>{showArchived ? "Hide archived" : `${archived} archived`}</ClusterButton> : null}
    </section>

    {policy ? <div className="sp">
      <section className="sp-card">
        <header>
          <input className="sp-title" aria-label="Policy name" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={() => { const next = title.trim(); if (!next) setTitle(policy.title); else if (next !== policy.title) void change({ title: next }); }} />
          <SettingsStateChip tone={policy.status === "archived" ? "neutral" : version ? "success" : "warning"}>{policy.status === "archived" ? "Archived" : version ? "Published" : "Not published"}</SettingsStateChip>
          <ClusterActionMenu label="Policy actions" iconOnly align="end" items={[{ id: "archive", label: policy.status === "archived" ? "Bring back" : "Archive", icon: "archive", onSelect: () => void change({ archived: policy.status !== "archived" }) }]} />
        </header>
        <ClusterSettingsRow label="Who it's for"><StudioAudiencePicker value={audience} onChange={(next) => { setAudience(next); if (next.mode === "all" || next.targets.length) void change({ audience: next }); }} disabled={busy} /></ClusterSettingsRow>
        <ClusterSettingsRow label="Needed to use Cluster" description="People can't get in until they agree."><ClusterToggle checked={policy.requiredForAccess} disabled={busy} aria-label="Needed to use Cluster" onCheckedChange={(on) => void change({ requiredForAccess: on })} /></ClusterSettingsRow>
        <ClusterSettingsRow label="Keep on their record" description="Adds the signed copy to their personnel record."><ClusterToggle checked={policy.recordAcceptance} disabled={busy} aria-label="Keep on their record" onCheckedChange={(on) => void change({ recordAcceptance: on })} /></ClusterSettingsRow>
        {error ? <p className="sp-error" role="alert">{error}</p> : null}
      </section>

      {draft ? <section className="sp-card">
        <header><h3>{version ? "New version" : "What it says"}</h3>{version ? <ClusterButton type="button" size="compact" variant="quiet" onClick={() => { void confirmDiscard().then((ok) => { if (ok) setDraft(null); }); }}>Cancel</ClusterButton> : null}</header>
        <ClusterTextarea className="sp-doc" aria-label="Policy text" value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} placeholder={"# Heading\n\nWhat people need to know. Markdown works."} />
        <div className="sp-form">
          <label><span>Version</span><ClusterInput value={draft.label} maxLength={80} onChange={(event) => setDraft({ ...draft, label: event.target.value })} /></label>
          <label><span>To agree, people</span><ClusterNativeSelect value={draft.mode} onChange={(event) => setDraft({ ...draft, mode: event.target.value })}>{MODES.filter(([mode]) => mode !== "none" || !policy.requiredForAccess).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}</ClusterNativeSelect></label>
          {draft.mode === "form" ? <label><span>Form</span><ClusterNativeSelect value={draft.formVersionId} onChange={(event) => setDraft({ ...draft, formVersionId: event.target.value })}><option value="">{published.length ? "Choose a form" : "No published forms"}</option>{published.map((form) => <option key={form.id} value={form.id}>{form.label}</option>)}</ClusterNativeSelect></label> : null}
          <ClusterButton type="button" variant="primary" busy={busy} disabled={!draft.body.trim() || !draft.label.trim() || (draft.mode === "form" && !draft.formVersionId)} onClick={() => void publish()}>Publish</ClusterButton>
        </div>
      </section> : version ? <section className="sp-card">
        <header><h3>{version.versionLabel}</h3><small className="sp-note">{version.publishedAt ? compactDateTime(version.publishedAt) : ""} · {MODES.find(([mode]) => mode === version.acceptanceMode)?.[1]}</small><ClusterButton type="button" size="compact" variant="secondary" onClick={() => setDraft(draftFrom(policy))}>Edit</ClusterButton></header>
        <pre className="sp-read">{version.bodyMarkdown}</pre>
      </section> : null}

      {(policy.versions?.length || 0) > 1 ? <section className="sp-card">
        <header><h3>Versions</h3></header>
        <table className="sp-table"><tbody>{policy.versions!.map((item) => <tr key={item.id}><td><b>{item.versionLabel}</b></td><td>{item.publishedAt ? compactDateTime(item.publishedAt) : "Draft"}</td><td>{item.acceptanceMode === "none" ? "—" : `${item.accepted} agreed`}</td></tr>)}</tbody></table>
      </section> : null}
    </div> : <p className="sp-note">Choose a policy.</p>}
  </div>;
}
