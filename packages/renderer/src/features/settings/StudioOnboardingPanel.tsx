import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioAudience } from "@cluster/shared";
import { api, queryApi } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect, ClusterTextarea } from "../../components/ClusterNativeControls";
import { ClusterVisualComposition } from "../../components/ClusterVisualMetrics";
import { RequestErrorState } from "../../components/RequestState";
import { StudioAudiencePicker } from "../studio-systems/StudioAudiencePicker";
import { InvBlock, InvEmpty, InvFacts, InvField, InvForm, InvList, InvPanel, InvRow, InvToolbar, InvView, due, shortDate } from "../inventory/inventory-ui";
import "./people-lifecycle.css";

const EVERYONE: StudioAudience = { mode: "all", targets: [] };
type StepKind = "packet" | "policy" | "form";
type StepDraft = { kind: StepKind; resourceId: string; required: boolean };
type ResourceOption = { id: string; label: string; kind: StepKind };
type Version = {
  id: string;
  versionLabel: string;
  status: string;
  assignmentCount: number;
  dueAfterDays?: number | null;
  reminderDaysBefore?: number | null;
  escalationDaysAfter?: number | null;
  steps?: Array<{ id: string; kind: StepKind; resourceId: string; resourceLabel: string; resourceVersionLabel?: string | null; required: boolean }>;
};
type Plan = { id: string; key: string; title: string; description?: string | null; status: string; audience: StudioAudience; versions?: Version[] };
type AssignmentLifecycle = {
  status: "active" | "revoked" | "cancelled" | "superseded" | string;
  state: "active" | "complete" | "overdue" | "inactive" | string;
  dueAt?: string | null;
  overdue?: boolean;
  lastReminderAt?: string | null;
  escalatedAt?: string | null;
  lifecycleNote?: string | null;
};
type ReportPerson = {
  assignmentId: string;
  user: { id: string; username: string; displayName?: string | null; preferredName?: string | null };
  assignedAt: string;
  complete: number;
  total: number;
  requiredComplete: number;
  requiredTotal: number;
  done: boolean;
  lifecycle: AssignmentLifecycle;
  steps: Array<{ id: string; kind: StepKind; resourceLabel: string; resourceVersionLabel?: string | null; required: boolean; complete: boolean; completedAt?: string | null }>;
};
type OnboardingReport = { plan: { id: string; title: string }; version: Version; assigned: number; active: number; completed: number; overdue: number; people: ReportPerson[] };

function slug(value: string) { return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "onboarding"; }
function optionalNumber(value: string) { const trimmed = value.trim(); return trimmed ? Number(trimmed) : null; }
function displayName(person: ReportPerson["user"]) { return person.preferredName || person.displayName || person.username; }
const KIND_ICON: Record<StepKind, ClusterIconName> = { packet: "packet", policy: "lock", form: "file" };
const KIND_LABEL: Record<StepKind, string> = { packet: "Packet", policy: "Policy", form: "Form" };
const currentVersion = (plan: Plan) => plan.versions?.find((version) => version.status === "published") || null;
const audienceLabel = (audience: StudioAudience) => audience.mode === "all" ? "Whole studio" : `${audience.mode === "exclude" ? "Everyone except " : ""}${audience.targets.length} group${audience.targets.length === 1 ? "" : "s"}`;

export function StudioOnboardingPanel() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [resources, setResources] = useState<ResourceOption[]>([]);
  const [draft, setDraft] = useState({ title: "", key: "", description: "", audience: EVERYONE as StudioAudience });
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [versionLabel, setVersionLabel] = useState("1.0");
  const [dueAfterDays, setDueAfterDays] = useState("");
  const [reminderDaysBefore, setReminderDaysBefore] = useState("3");
  const [escalationDaysAfter, setEscalationDaysAfter] = useState("1");
  const [supersedePreviousAssignments, setSupersedePreviousAssignments] = useState(false);
  const [steps, setSteps] = useState<StepDraft[]>([]);
  const [newStep, setNewStep] = useState<StepDraft>({ kind: "packet", resourceId: "", required: true });
  const [reportData, setReportData] = useState<OnboardingReport | null>(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const retryActionRef = useRef<null | (() => void)>(null);
  const actionInFlightRef = useRef(false);
  const selected = plans.find((plan) => plan.id === selectedPlanId) || null;
  const available = useMemo(() => resources.filter((resource) => resource.kind === newStep.kind), [resources, newStep.kind]);

  async function load(force = false) {
    setLoadError(null);
    const [onboarding, packetResult, formResult, policyResult] = await Promise.all([
      queryApi<{ plans: Plan[] }>("/api/studio-systems/onboarding", { force, staleMs: 5_000, tags: ["studio-systems", "onboarding"] }),
      queryApi<{ packets: Array<{ title: string; packetDefinition?: { id?: string; versionLabel?: string } }> }>("/api/packets", { force, staleMs: 10_000, tags: ["packets"] }),
      queryApi<{ forms: Array<{ title: string; status: string; purpose?: string; versions?: Array<{ id: string; version: number; status: string }> }> }>("/api/studio-systems/forms", { force, staleMs: 10_000, tags: ["studio-systems", "forms"] }),
      queryApi<{ policies: Array<{ title: string; status: string; versions?: Array<{ id: string; versionLabel: string; status: string }> }> }>("/api/studio-systems/policies", { force, staleMs: 10_000, tags: ["studio-systems", "policies"] }),
    ]);
    setPlans(onboarding.plans || []);
    setSelectedPlanId((current) => onboarding.plans.some((plan) => plan.id === current) ? current : "");
    const next: ResourceOption[] = [];
    for (const packet of packetResult.packets || []) if (packet.packetDefinition?.id) next.push({ id: packet.packetDefinition.id, label: `${packet.title} · ${packet.packetDefinition.versionLabel || "1.0"}`, kind: "packet" });
    for (const form of formResult.forms || []) { const version = form.versions?.find((item) => item.status === "published"); if (form.status === "active" && form.purpose !== "application" && version) next.push({ id: version.id, label: `${form.title} · v${version.version}`, kind: "form" }); }
    for (const policy of policyResult.policies || []) { const version = policy.versions?.find((item) => item.status === "published"); if (policy.status === "active" && version) next.push({ id: version.id, label: `${policy.title} · ${version.versionLabel}`, kind: "policy" }); }
    setResources(next);
  }
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void load().catch((error) => { if (!cancelled) setLoadError(error); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { setReportData((current) => current && current.plan.id === selectedPlanId ? current : null); }, [selectedPlanId]);

  async function retryCommittedRefresh() {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setBusyAction("refresh");
    setActionError(null);
    setStatus("Refreshing…");
    retryActionRef.current = () => { void retryCommittedRefresh(); };
    try {
      await load(true);
      retryActionRef.current = null;
      setStatus("Refreshed. The last action wasn't repeated.");
    } catch (error) {
      setStatus("");
      setActionError(error);
    } finally {
      actionInFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function runAction<T>(key: string, workingMessage: string, action: () => Promise<T>, onSuccess: (result: T) => Promise<void> | void, readOnly = false) {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setBusyAction(key);
    setActionError(null);
    setStatus(workingMessage);
    // A timed-out write may already have committed. Only read-only actions can be replayed.
    retryActionRef.current = readOnly
      ? () => { void runAction(key, workingMessage, action, onSuccess, true); }
      : () => { void retryCommittedRefresh(); };
    let result: T;
    try {
      result = await action();
    } catch (error) {
      setStatus("");
      setActionError(error);
      actionInFlightRef.current = false;
      setBusyAction(null);
      return;
    }

    // The write is committed at this point. Never let a failed follow-up read make Retry repeat it.
    retryActionRef.current = null;
    try {
      await onSuccess(result);
    } catch (error) {
      setStatus("");
      setActionError(error);
      retryActionRef.current = () => { void retryCommittedRefresh(); };
    } finally {
      actionInFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function createPlan() {
    if (!draft.title.trim() || (draft.audience.mode !== "all" && !draft.audience.targets.length)) return;
    const payload = { ...draft, key: slug(draft.key || draft.title) };
    await runAction("create-plan", "Creating onboarding plan…",
      () => api<Plan>("/api/studio-systems/onboarding", { method: "POST", body: JSON.stringify(payload) }),
      async (created) => {
        setDraft({ title: "", key: "", description: "", audience: EVERYONE });
        setCreating(false);
        setSelectedPlanId(created.id);
        setStatus("Plan created. Add its steps and publish.");
        await load(true);
      });
  }
  function addStep() {
    if (!newStep.resourceId || busyAction) return;
    setSteps((current) => current.some((step) => step.kind === newStep.kind && step.resourceId === newStep.resourceId)
      ? current : [...current, { ...newStep }]);
    setNewStep((current) => ({ ...current, resourceId: "" }));
  }
  function moveStep(index: number, direction: -1 | 1) {
    setSteps((current) => {
      const other = index + direction;
      if (other < 0 || other >= current.length) return current;
      const next = [...current];
      [next[index], next[other]] = [next[other], next[index]];
      return next;
    });
  }
  async function publishVersion() {
    if (!selected || !steps.length || !versionLabel.trim()) return;
    const planId = selected.id;
    const payload = { versionLabel, steps: [...steps], publish: true, dueAfterDays: optionalNumber(dueAfterDays), reminderDaysBefore: optionalNumber(reminderDaysBefore), escalationDaysAfter: optionalNumber(escalationDaysAfter), supersedePreviousAssignments };
    await runAction("publish-version", "Publishing onboarding version…",
      () => api<{ assigned: number; superseded: number }>(`/api/studio-systems/onboarding/${planId}/versions`, { method: "POST", body: JSON.stringify(payload) }),
      async (result) => {
        setSteps([]);
        setEditing(false);
        setSupersedePreviousAssignments(false);
        setStatus(`Published and assigned to ${result.assigned} ${result.assigned === 1 ? "person" : "people"}${result.superseded ? `; ${result.superseded} moved from older versions` : ""}.`);
        await load(true);
      });
  }
  async function reconcile(versionId: string) {
    await runAction(`reconcile:${versionId}`, "Assigning to anyone missing…",
      () => api<{ eligible: number; assigned: number }>(`/api/studio-systems/onboarding/versions/${versionId}/assign`, { method: "POST" }),
      async (result) => {
        setStatus(result.assigned ? `Assigned to ${result.assigned} more ${result.assigned === 1 ? "person" : "people"}.` : "Everyone who should have it already does.");
        await load(true);
        if (reportData?.version.id === versionId) await loadReport(versionId, false, true);
      });
  }
  async function loadReport(versionId: string, announce = true, nested = false) {
    const execute = async () => {
      const result = await api<OnboardingReport>(`/api/studio-systems/onboarding/versions/${versionId}/report`);
      setReportData(result);
      if (announce) setStatus(`${result.completed} of ${result.assigned} assigned people completed all required steps · ${result.overdue} overdue.`);
      return result;
    };
    if (nested) { await execute(); return; }
    await runAction(`report:${versionId}`, "Loading onboarding progress…", execute, () => undefined, true);
  }
  async function changeLifecycle(person: ReportPerson, action: "revoke" | "cancel" | "reactivate") {
    const key = `lifecycle:${person.assignmentId}:${action}`;
    await runAction(key, `Updating ${displayName(person.user)} onboarding…`,
      () => api(`/api/studio-systems/onboarding/assignments/${person.assignmentId}/lifecycle`, { method: "PATCH", body: JSON.stringify({ action }) }),
      async () => {
        setStatus(`${displayName(person.user)} onboarding ${action === "reactivate" ? "reactivated" : action === "revoke" ? "revoked" : "cancelled"}.`);
        await load(true);
        if (reportData) await loadReport(reportData.version.id, false, true);
      });
  }
  async function runLifecycle() {
    await runAction("run-lifecycle", "Checking reminders…",
      () => api<{ queued: boolean; jobId: string }>("/api/studio-systems/onboarding/lifecycle/run", { method: "POST" }),
      (result) => { setStatus("Reminders and escalations are being checked now."); });
  }

  // Progress for the current version loads with the plan; it's a read, so a failure just shows.
  const current = selected ? currentVersion(selected) : null;
  useEffect(() => {
    if (!current) { setReportData(null); return; }
    void loadReport(current.id, false, true).catch(setActionError);
  }, [current?.id]);
  function startNewVersion(plan: Plan) {
    const base = currentVersion(plan) || plan.versions?.[0];
    setSteps((base?.steps || []).map((step) => ({ kind: step.kind, resourceId: step.resourceId, required: step.required })));
    const [major, minor] = String(base?.versionLabel || "0.9").split(".").map((part) => Number(part) || 0);
    setVersionLabel(base ? `${major}.${minor + 1}` : "1.0");
    setDueAfterDays(base?.dueAfterDays == null ? "" : String(base.dueAfterDays));
    setReminderDaysBefore(base?.reminderDaysBefore == null ? "" : String(base.reminderDaysBefore));
    setEscalationDaysAfter(base?.escalationDaysAfter == null ? "" : String(base.escalationDaysAfter));
    setEditing(true);
  }
  const close = () => { setSelectedPlanId(""); setCreating(false); setEditing(false); setExpanded(false); };
  const needle = search.trim().toLowerCase();
  const shown = plans.filter((plan) => !needle || `${plan.title} ${plan.description || ""}`.toLowerCase().includes(needle));
  const notice = { message: actionError ? "" : status, clear: () => setStatus("") };
  const errorBox = actionError ? <RequestErrorState compact error={actionError} title="That didn't go through" onRetry={() => retryActionRef.current?.()} /> : null;

  if (loading && !plans.length) return <div className="inv-view"><InvList label="Loading plans" loading>{[]}</InvList></div>;
  if (loadError && !plans.length) return <RequestErrorState error={loadError} title="Onboarding could not be loaded" onRetry={() => { setLoading(true); setLoadError(null); void load(true).catch(setLoadError).finally(() => setLoading(false)); }} />;

  const list = <>
    <InvToolbar search={search} onSearch={setSearch} placeholder="Search plans">
      <ClusterButton size="compact" variant="primary" onClick={() => { setSelectedPlanId(""); setEditing(false); setCreating(true); }}><ClusterIcon name="plus" />New plan</ClusterButton>
    </InvToolbar>
    <InvList label="Onboarding plans" empty={<InvEmpty icon="check" title={needle ? "No matching plans" : "No onboarding plans yet"} action={needle ? null : <ClusterButton size="compact" variant="primary" onClick={() => setCreating(true)}><ClusterIcon name="plus" />New plan</ClusterButton>} />}>
      {shown.map((plan) => {
        const version = currentVersion(plan);
        return <InvRow key={plan.id} icon="check" title={plan.title} selected={plan.id === selectedPlanId}
          subtitle={[audienceLabel(plan.audience), version ? `${version.steps?.length || 0} steps` : ""].filter(Boolean).join(" · ")}
          trailing={version ? <span className="inv-count">{version.assignmentCount || 0}<small> assigned</small></span> : null}
          status={plan.status !== "active" ? { label: plan.status } : version ? { label: version.versionLabel, tone: "good" } : { label: "Draft", tone: "warning" }}
          onClick={() => { setCreating(false); setEditing(false); setSelectedPlanId((id) => id === plan.id ? "" : plan.id); }} />;
      })}
    </InvList>
  </>;

  const creator = <InvPanel icon="check" title="New onboarding plan" expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} notice={notice}>
    {errorBox}
    <InvForm title="Plan" submit="Create plan" busy={busyAction === "create-plan"} disabled={Boolean(busyAction) || !draft.title.trim() || (draft.audience.mode !== "all" && !draft.audience.targets.length)} onCancel={close} onSubmit={() => void createPlan()}>
      <InvField label="Name" wide><ClusterInput autoFocus value={draft.title} placeholder="New artist onboarding" onChange={(event) => setDraft((old) => ({ ...old, title: event.target.value, key: slug(event.target.value) }))} /></InvField>
      <InvField label="Description" wide><ClusterTextarea rows={2} value={draft.description} onChange={(event) => setDraft((old) => ({ ...old, description: event.target.value }))} /></InvField>
      <InvField label="Who gets it" wide><StudioAudiencePicker value={draft.audience} onChange={(audience) => setDraft((old) => ({ ...old, audience }))} compact /></InvField>
    </InvForm>
  </InvPanel>;

  const report = reportData && current && reportData.version.id === current.id ? reportData : null;
  const editor = selected && editing ? <InvForm title={current ? "New version" : "First version"} submit="Publish and assign" busy={busyAction === "publish-version"}
    disabled={Boolean(busyAction) || !steps.length || !versionLabel.trim()} onCancel={() => setEditing(false)} onSubmit={() => void publishVersion()}>
    <InvField label="Version"><ClusterInput value={versionLabel} onChange={(event) => setVersionLabel(event.target.value)} /></InvField>
    <InvField label="Due after (days)"><ClusterInput type="number" min="1" value={dueAfterDays} placeholder="No due date" onChange={(event) => setDueAfterDays(event.target.value)} /></InvField>
    <InvField label="Remind (days before)"><ClusterInput type="number" min="0" value={reminderDaysBefore} placeholder="Off" onChange={(event) => setReminderDaysBefore(event.target.value)} /></InvField>
    <InvField label="Escalate (days after)"><ClusterInput type="number" min="0" value={escalationDaysAfter} placeholder="Off" onChange={(event) => setEscalationDaysAfter(event.target.value)} /></InvField>
    <div className="inv-field inv-field--wide"><span>Steps</span>
      <ol className="onb-steps">{steps.map((step, index) => <li key={`${step.kind}:${step.resourceId}`}>
        <ClusterIcon name={KIND_ICON[step.kind]} /><span>{resources.find((resource) => resource.id === step.resourceId)?.label || "Unavailable item"}</span>
        <label className="inv-toggle"><input type="checkbox" checked={step.required} onChange={(event) => setSteps((old) => old.map((entry, at) => at === index ? { ...entry, required: event.target.checked } : entry))} />Required</label>
        <ClusterButton size="compact" variant="quiet" aria-label="Move up" disabled={index === 0} onClick={() => moveStep(index, -1)}><ClusterIcon name="chevron-up" /></ClusterButton>
        <ClusterButton size="compact" variant="quiet" aria-label="Move down" disabled={index === steps.length - 1} onClick={() => moveStep(index, 1)}><ClusterIcon name="chevron-down" /></ClusterButton>
        <ClusterButton size="compact" variant="quiet" aria-label="Remove" onClick={() => setSteps((old) => old.filter((_, at) => at !== index))}><ClusterIcon name="close" /></ClusterButton>
      </li>)}</ol>
      <span className="inv-inline">
        <ClusterNativeSelect aria-label="Step type" value={newStep.kind} onChange={(event) => setNewStep({ kind: event.target.value as StepKind, resourceId: "", required: true })}>{(["packet", "policy", "form"] as StepKind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}</ClusterNativeSelect>
        <ClusterNativeSelect aria-label="Item" value={newStep.resourceId} onChange={(event) => setNewStep((old) => ({ ...old, resourceId: event.target.value }))}><option value="">{available.length ? `Choose a ${KIND_LABEL[newStep.kind].toLowerCase()}…` : `No published ${KIND_LABEL[newStep.kind].toLowerCase()}s`}</option>{available.map((resource) => <option key={resource.id} value={resource.id}>{resource.label}</option>)}</ClusterNativeSelect>
        <ClusterButton size="compact" variant="secondary" disabled={!newStep.resourceId} onClick={addStep}><ClusterIcon name="plus" />Add</ClusterButton>
      </span>
    </div>
    {current ? <label className="inv-toggle inv-field--wide"><input type="checkbox" checked={supersedePreviousAssignments} onChange={(event) => setSupersedePreviousAssignments(event.target.checked)} />Move people on older versions to this one</label> : null}
  </InvForm> : null;

  const panel = selected ? <InvPanel key={selected.id} icon="check" title={selected.title} subtitle={audienceLabel(selected.audience)}
    status={current ? { label: current.versionLabel, tone: "good" } : { label: "Draft", tone: "warning" }} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} notice={notice}
    actions={<>
      <ClusterButton size="compact" variant="primary" selected={editing} onClick={() => editing ? setEditing(false) : startNewVersion(selected)}><ClusterIcon name={current ? "pen" : "plus"} />{current ? "New version" : "Add steps"}</ClusterButton>
      {current ? <ClusterButton size="compact" variant="quiet" busy={busyAction === `reconcile:${current.id}`} disabled={Boolean(busyAction)} title="Assign to anyone in the audience who doesn't have it yet" onClick={() => void reconcile(current.id)}><ClusterIcon name="users" />Assign missing</ClusterButton> : null}
      <span className="inv-panel__spacer" />
      {current ? <ClusterButton size="compact" variant="quiet" busy={busyAction === "run-lifecycle"} disabled={Boolean(busyAction)} onClick={() => void runLifecycle()}><ClusterIcon name="bell" />Send reminders</ClusterButton> : null}
    </>}>
    {errorBox}
    {editor}
    {selected.description ? <p className="inv-notes">{selected.description}</p> : null}
    <div className="inv-panel__columns">
      <div className="inv-panel__main">
        <InvBlock title="Steps" aside={current ? <small>{current.steps?.length || 0}</small> : null}>
          {current?.steps?.length ? <ol className="onb-steps onb-steps--read">{current.steps.map((step) => <li key={step.id}>
            <ClusterIcon name={KIND_ICON[step.kind]} /><span>{step.resourceLabel}{step.resourceVersionLabel ? <small> · {step.resourceVersionLabel}</small> : null}</span>
            {step.required ? null : <span className="inv-pill">Optional</span>}
          </li>)}</ol> : <p className="inv-muted">Not published yet. Add steps from Packets, Policies and Forms.</p>}
          {current ? <InvFacts rows={[
            ["Due", current.dueAfterDays == null ? "No due date" : `${current.dueAfterDays} days after start`],
            ["Reminder", current.reminderDaysBefore == null ? "Off" : `${current.reminderDaysBefore} days before`],
            ["Escalation", current.escalationDaysAfter == null ? "Off" : `${current.escalationDaysAfter} days after`],
          ]} /> : null}
        </InvBlock>
        {(selected.versions?.length || 0) > 1 ? <InvBlock title="Versions"><ul className="inv-ov__list">{selected.versions!.map((version) => <li key={version.id}>
          <span className="inv-row__icon"><ClusterIcon name="clock" /></span><span className="inv-row__copy"><strong>{version.versionLabel}</strong><small>{version.steps?.length || 0} steps · {version.assignmentCount || 0} assigned</small></span>
          <span className="inv-pill" data-tone={version.status === "published" ? "good" : undefined}>{version.status}</span>
        </li>)}</ul></InvBlock> : null}
      </div>
      <div className="inv-panel__side">
        <InvBlock title="People" aside={current ? <ClusterButton size="compact" variant="quiet" busy={busyAction === `report:${current.id}`} disabled={Boolean(busyAction)} onClick={() => void loadReport(current.id)}><ClusterIcon name="refresh" />Refresh</ClusterButton> : null}>
          {!current ? <p className="inv-muted">People are assigned when the first version is published.</p> : !report ? <InvList label="Loading progress" loading>{[]}</InvList> : <>
            {report.assigned ? <ClusterVisualComposition label="Progress" total={report.assigned} parts={[{ label: "Done", value: report.completed, tone: "good" }, { label: "Overdue", value: report.overdue, tone: "danger" }, { label: "In progress", value: Math.max(0, report.active - report.overdue - report.completed), tone: "accent" }]} /> : null}
            {report.people.length ? <ul className="inv-holders">{report.people.map((person) => {
              const lateness = person.done ? { label: "Done", tone: "good" as const } : person.lifecycle.status !== "active" ? { label: person.lifecycle.status } : person.lifecycle.dueAt ? due(person.lifecycle.dueAt, "Due", "Overdue", 3) : null;
              return <li key={person.assignmentId} data-closed={person.lifecycle.status !== "active" || undefined}>
                <div className="inv-holder">
                  <span className="inv-avatar">{displayName(person.user).slice(0, 1)}</span>
                  <span className="inv-holder__copy"><strong>{displayName(person.user)}</strong><small>{person.requiredComplete}/{person.requiredTotal} required{person.lifecycle.escalatedAt ? ` · escalated ${shortDate(person.lifecycle.escalatedAt)}` : person.lifecycle.lastReminderAt ? ` · reminded ${shortDate(person.lifecycle.lastReminderAt)}` : ""}</small></span>
                  {lateness ? <span className="inv-pill" data-tone={lateness.tone}>{lateness.label}</span> : null}
                </div>
                <div className="onb-progress" aria-label={`${person.complete} of ${person.total} steps done`}>{person.steps.map((step) => <i key={step.id} data-done={step.complete || undefined} data-optional={!step.required || undefined} title={`${step.resourceLabel}${step.complete ? ` · done ${shortDate(step.completedAt)}` : ""}`} />)}</div>
                <div className="inv-holder__actions">{person.lifecycle.status === "active"
                  ? <><ClusterButton size="compact" variant="quiet" disabled={Boolean(busyAction)} onClick={() => void changeLifecycle(person, "cancel")}>Cancel</ClusterButton><ClusterButton size="compact" variant="quiet" className="inv-danger" disabled={Boolean(busyAction)} onClick={() => void changeLifecycle(person, "revoke")}>Revoke</ClusterButton></>
                  : <ClusterButton size="compact" variant="quiet" disabled={Boolean(busyAction)} onClick={() => void changeLifecycle(person, "reactivate")}>Reactivate</ClusterButton>}</div>
              </li>;
            })}</ul> : <p className="inv-muted">Nobody is assigned yet.</p>}
          </>}
        </InvBlock>
      </div>
    </div>
  </InvPanel> : null;

  return <InvView open={Boolean(panel || creating)} expanded={expanded} list={list} panel={creating ? creator : panel} />;
}
