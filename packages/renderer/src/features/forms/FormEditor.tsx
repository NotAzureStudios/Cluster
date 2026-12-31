import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, queryApi } from "../../core/api";
import { studioFormSchemaDefinitionSchema, type StudioAudience } from "@cluster/shared";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { StudioAudiencePicker } from "../studio-systems/StudioAudiencePicker";
import { StudioFormAssignmentsPanel } from "../settings/StudioFormAssignmentsPanel";
import { StudioFormReviewersPanel } from "../settings/StudioFormReviewersPanel";
import { StudioFormSubmissionsPanel } from "../settings/StudioFormSubmissionsPanel";
import { StudioApplicationsPanel } from "../settings/StudioApplicationsPanel";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ClusterIconButton } from "../../components/ClusterButton";
import { StudioFormRunner } from "../studio-systems/StudioFormRunner";
import { FormBuilder, type FormTemplate } from "./FormBuilder";
import { asksTooEarly, fieldsFrom, finishFields, isChoice, type Field } from "./form-fields";
import "../application/admin-control-center.css";
import "../settings/settings-workspace.css";
import "../notes/notes.css";
import "./forms-page.css";

type Version = { id: string; version: number; status: string; updatedAt?: string; schema?: { fields?: Field[] }; settings?: Record<string, any> };
type Form = { id: string; key: string; title: string; description?: string | null; audience?: StudioAudience; updatedAt?: string; purpose: string; status: string; versions?: Version[] };

const EVERYONE: StudioAudience = { mode: "all", targets: [] };
const published = (form: Form) => (form.versions || []).some((version) => version.status === "published");

/** An ISO time as a date and time box shows it. */
function localTime(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "";
}

/** A form opened full-window, like a note: Questions, Responses and Settings. */
export function FormWindow({ formId, closeLabel = "Back", onClose, targetSubmissionId = null }: { formId: string; closeLabel?: string; onClose: () => void; targetSubmissionId?: string | null }) {
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState("");
  async function load(force = false) {
    try {
      const result = await queryApi<{ forms: Form[] }>("/api/studio-systems/forms", { staleMs: 5_000, force, tags: ["studio-systems", "forms"] });
      const found = (result.forms || []).find((item) => item.id === formId);
      if (found) setForm(found); else setError("This form is no longer available.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The form couldn't be loaded."); }
  }
  useEffect(() => { void load(); }, [formId]);
  return createPortal(<div id={`form-window-${formId}`} className="library-note-window fw" role="dialog" aria-modal="true" aria-label={form?.title || "Form"}>
    {form ? <FormEditor key={form.id} form={form} closeLabel={closeLabel} onClose={onClose} onChanged={() => load(true)} onDeleted={onClose} targetSubmissionId={targetSubmissionId} />
      : <div className="fe"><header className="fe-head"><ClusterIconButton size="compact" label={closeLabel} onClick={onClose}><ClusterIcon name="chevron-left" /></ClusterIconButton></header><p className="fs-empty">{error || "Loading…"}</p></div>}
  </div>, document.body);
}

function FormEditor({ form, closeLabel, onClose, onChanged, onDeleted, targetSubmissionId }: { form: Form; closeLabel: string; onClose: () => void; onChanged: () => Promise<void>; onDeleted: () => void; targetSubmissionId: string | null }) {
  const latest = form.versions?.[0];
  const [view, setView] = useState<"questions" | "preview" | "responses" | "settings">(targetSubmissionId ? "responses" : "questions");
  const [title, setTitle] = useState(form.title);
  const [description, setDescription] = useState(form.description || "");
  const [audience, setAudience] = useState<StudioAudience>(form.audience || EVERYONE);
  const [fields, setFields] = useState<Field[]>(() => (latest?.schema?.fields || []).map((field, index) => ({ ...field, id: field.id || `question_${index + 1}`, description: field.description || "", options: field.options || [] })));
  const [settings, setSettings] = useState<Record<string, any>>(() => ({ ...latest?.settings, acceptingResponses: latest?.settings?.acceptingResponses !== false, allowMultipleSubmissions: latest?.settings?.allowMultipleSubmissions === true, confirmationMessage: latest?.settings?.confirmationMessage || "Thanks — your response was recorded.", publicApplication: latest?.settings?.publicApplication === true, notifyAdminsOnSubmission: latest?.settings?.notifyAdminsOnSubmission !== false, privacyNotice: latest?.settings?.privacyNotice || "" }));
  const [purpose, setPurpose] = useState(form.purpose);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const isPublished = published(form);
  const application = purpose === "application";

  const touch = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setDirty(true); };
  const changeFields = (next: Field[]) => { setFields(next); setDirty(true); };
  /** An empty form becomes the template; otherwise its questions join the ones here. */
  function useTemplate(template: FormTemplate) {
    changeFields([...fields, ...fieldsFrom(template.fields)]);
    if (fields.length) return;
    if (!title.trim() || title === "Untitled form") setTitle(template.title);
    if (!description.trim()) setDescription(template.description);
    if (template.purpose === "application" && purpose === "general" && !isPublished) setPurpose("application");
  }

  async function save(publish: boolean) {
    const normalized = finishFields(fields);
    if (!normalized.length) { setMessage("Add at least one question."); return; }
    const early = fields.findIndex((_, index) => asksTooEarly(fields, index));
    if (early >= 0) { setMessage(`"${normalized[early].label}" has to come after the question it depends on.`); return; }
    const repeated = normalized.find((field) => isChoice(field.type) && new Set(field.options.map((option) => option.toLowerCase())).size !== field.options.length);
    if (repeated) { setMessage(`"${repeated.label}" has the same answer twice.`); return; }
    const check = studioFormSchemaDefinitionSchema.safeParse({ fields: normalized });
    if (!check.success) { setMessage(check.error.issues[0]?.message || "A question is incomplete."); return; }
    setBusy(true); setMessage("");
    try {
      if (title.trim() !== form.title || description !== (form.description || "") || JSON.stringify(audience) !== JSON.stringify(form.audience || EVERYONE) || purpose !== form.purpose) {
        await api(`/api/studio-systems/forms/${form.id}`, { method: "PATCH", body: JSON.stringify({ expectedUpdatedAt: form.updatedAt, title: title.trim() || "Untitled form", description, audience, ...(purpose !== form.purpose ? { purpose } : {}) }) });
      }
      const payload = { schema: { fields: normalized }, settings: { allowDrafts: true, ...settings, publicApplication: application && settings.publicApplication } , publish };
      if (latest?.status === "draft" && latest.updatedAt) await api(`/api/studio-systems/forms/${form.id}/versions/${latest.id}`, { method: "PATCH", body: JSON.stringify({ ...payload, expectedUpdatedAt: latest.updatedAt }) });
      else await api(`/api/studio-systems/forms/${form.id}/versions`, { method: "POST", body: JSON.stringify(payload) });
      setFields(normalized);
      setDirty(false); setMessage(publish ? "Published." : "Saved.");
      await onChanged();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Not saved."); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!(await confirmCluster({ title: `Archive ${form.title}?`, message: "It stops accepting responses. Existing responses are kept.", confirmLabel: "Archive", tone: "danger" }))) return;
    try { await api(`/api/studio-systems/forms/${form.id}`, { method: "PATCH", body: JSON.stringify({ expectedUpdatedAt: form.updatedAt, title: form.title, description: form.description || "", audience: form.audience || EVERYONE, status: "archived" }) }); onDeleted(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Not archived."); }
  }

  const saveRef = useRef(save);
  saveRef.current = save;
  const canSave = useRef(false);
  canSave.current = dirty && !busy;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "s") { event.preventDefault(); if (canSave.current) void saveRef.current(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Closing the tab asks too; the browser words that one.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function leave() {
    if (dirty && !(await confirmCluster({ title: "Leave without saving?", message: "Your changes to this form will be lost.", confirmLabel: "Leave", tone: "danger" }))) return;
    onClose();
  }

  const responsesLabel = useMemo(() => application ? "Applicants" : "Responses", [application]);
  return <div className="fe">
    <header className="fe-head">
      <div className="fe-head__start"><ClusterIconButton size="compact" label={closeLabel} onClick={() => void leave()}><ClusterIcon name="chevron-left" /></ClusterIconButton><strong>{title || "Untitled form"}</strong></div>
      <ClusterSegmentedControl value={view} onChange={(value) => setView(value as typeof view)} label="Form views" size="compact"
        options={[{ value: "questions", label: "Questions" }, { value: "preview", label: "Preview" }, { value: "responses", label: responsesLabel }, { value: "settings", label: "Settings" }]} />
      <div className="fe-head__end">
        <span className="fe-msg" role="status">{message || (dirty ? "Unsaved changes" : "")}</span>
        <span className="fe-state" data-live={isPublished || undefined}>{isPublished ? "Published" : "Draft"}</span>
        <ClusterButton size="compact" disabled={busy || !dirty} onClick={() => void save(false)}>Save</ClusterButton>
        <ClusterButton size="compact" variant="primary" busy={busy} onClick={() => void save(true)}>{isPublished ? "Publish changes" : "Publish"}</ClusterButton>
      </div>
    </header>
    <div className="fe-body">
    {view === "questions" ? <FormBuilder fields={fields} onChange={changeFields} onTemplate={useTemplate}>
      <section className="fe-card fe-card--title">
        <input className="fe-title" value={title} onChange={(event) => touch(setTitle)(event.target.value)} placeholder="Form title" aria-label="Form title" />
        <textarea className="fe-desc" value={description} onChange={(event) => touch(setDescription)(event.target.value)} placeholder="Description" rows={2} aria-label="Form description" />
      </section>
    </FormBuilder> : null}

    {view === "preview" ? <div className="fe-doc fe-try">
      {fields.length ? <StudioFormRunner drafts={false} submitLabel="Try sending it"
        document={{ form: { key: form.key, title: title || "Untitled form", description }, version: { id: "preview", schema: { fields: finishFields(fields) }, settings } }}
        submit={async () => ({ confirmationMessage: `${settings.confirmationMessage || "Submitted."} (Only a preview: nothing was sent.)` })} /> : <p className="fs-empty">Add a question to see the form.</p>}
    </div> : null}

    {view === "responses" ? <div className="fe-panel">{isPublished
      ? application ? <StudioApplicationsPanel targetApplicationId={null} /> : <StudioFormSubmissionsPanel formId={form.id} targetSubmissionId={targetSubmissionId} />
      : <p className="fs-empty">Publish the form to start collecting responses.</p>}</div> : null}

    {view === "settings" ? <div className="fe-doc">
      <section className="fe-card fe-set">
        <h3>Who can fill it</h3>
        <StudioAudiencePicker value={audience} onChange={touch(setAudience)} compact />
        {application ? <label className="fe-check"><input type="checkbox" checked={Boolean(settings.publicApplication)} onChange={(event) => touch(setSettings)({ ...settings, publicApplication: event.target.checked })} /> Anyone can apply, without an account</label> : null}
      </section>
      <section className="fe-card fe-set">
        <h3>Responses</h3>
        {["general", "application"].includes(form.purpose) && !isPublished ? <label className="fe-check"><input type="checkbox" checked={application} onChange={(event) => touch(setPurpose)(event.target.checked ? "application" : "general")} /> This is an application to join the studio</label> : null}
        <label className="fe-check"><input type="checkbox" checked={Boolean(settings.acceptingResponses)} onChange={(event) => touch(setSettings)({ ...settings, acceptingResponses: event.target.checked })} /> Accepting responses</label>
        <label className="fe-field"><span>Closes on</span><input type="datetime-local" value={localTime(settings.closesAt)} onChange={(event) => touch(setSettings)({ ...settings, closesAt: event.target.value ? new Date(event.target.value).toISOString() : null })} /></label>
        <label className="fe-field"><span>Closes after this many responses</span><input type="number" min={1} max={100000} value={settings.maxResponses || ""} placeholder="No limit" onChange={(event) => touch(setSettings)({ ...settings, maxResponses: Math.max(0, Math.floor(Number(event.target.value))) || null })} /></label>
        {!application ? <label className="fe-check"><input type="checkbox" checked={Boolean(settings.allowMultipleSubmissions)} onChange={(event) => touch(setSettings)({ ...settings, allowMultipleSubmissions: event.target.checked })} /> Allow more than one response per person</label> : null}
        <label className="fe-check"><input type="checkbox" checked={Boolean(settings.notifyAdminsOnSubmission)} onChange={(event) => touch(setSettings)({ ...settings, notifyAdminsOnSubmission: event.target.checked })} /> Notify admins on each response</label>
        {application ? null : <>
          <label className="fe-field"><span>Due (late answers still count)</span><input type="datetime-local" value={localTime(settings.dueAt)} onChange={(event) => { const dueAt = event.target.value ? new Date(event.target.value).toISOString() : null; touch(setSettings)({ ...settings, dueAt, ...(dueAt ? {} : { reminderDaysBefore: null, remindWhenOverdue: false }) }); }} /></label>
          {settings.dueAt ? <>
            <label className="fe-field"><span>Remind people</span><select value={settings.reminderDaysBefore || ""} onChange={(event) => touch(setSettings)({ ...settings, reminderDaysBefore: Number(event.target.value) || null })}><option value="">Never</option>{[1, 2, 3, 7, 14].map((days) => <option key={days} value={days}>{days === 1 ? "The day before" : `${days} days before`}</option>)}</select></label>
            <label className="fe-check"><input type="checkbox" checked={Boolean(settings.remindWhenOverdue)} onChange={(event) => touch(setSettings)({ ...settings, remindWhenOverdue: event.target.checked })} /> Remind them again once it's late</label>
          </> : null}
        </>}
        <label className="fe-field"><span>Confirmation message</span><input value={settings.confirmationMessage} onChange={(event) => touch(setSettings)({ ...settings, confirmationMessage: event.target.value })} /></label>
        {application ? <label className="fe-field"><span>Privacy notice</span><textarea rows={3} value={settings.privacyNotice} onChange={(event) => touch(setSettings)({ ...settings, privacyNotice: event.target.value })} /></label> : null}
      </section>
      <section className="fe-card fe-set">
        <h3>Form</h3>
        <p className="fe-muted">Key <code>{form.key}</code> · version {latest?.version || 0}</p>
        <ClusterButton variant="quiet" onClick={() => void remove()}><ClusterIcon name="archive" /> Archive form</ClusterButton>
      </section>
      <p className="fe-muted">Changes here apply when you Save or Publish.</p>
      {isPublished && !application ? <><section className="fe-card fe-set"><StudioFormAssignmentsPanel formId={form.id} /></section><section className="fe-card fe-set"><StudioFormReviewersPanel formId={form.id} /></section></> : null}
    </div> : null}
    </div>
  </div>;
}
