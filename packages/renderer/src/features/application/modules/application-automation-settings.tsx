import { ClusterToggle } from "../../../components/ClusterToggle";
import "../../admin/admin-ops.css";
import "../../settings/settings-pages.css";
import { ClusterActionMenu } from "../../../components/ClusterContextActions";
import "../styles/automation-settings.css";
import {
  CLUSTER_CUSTOM_FIELD_ACCESS,
  CLUSTER_CUSTOM_FIELD_ENTITIES,
  CLUSTER_CUSTOM_FIELD_TYPES,
  CLUSTER_STUDIO_AUTOMATION_ACTION_TYPES,
  CLUSTER_STUDIO_AUTOMATION_CONDITION_OPERATORS,
  CLUSTER_STUDIO_AUTOMATION_TRIGGERS,
} from "@cluster/shared";
import { ClusterNativeSelect, ClusterInput } from "../../../components/ClusterNativeControls";

import { useEffect, useMemo, useState } from "react";
import { api } from "../../../core/api";
import { useProjectWorkflowList } from "../../../core/project-workflow-storage";
import { TOOL_LEVEL_OPTIONS, TOOL_PERMISSION_OPTIONS, type ToolPermissionKey, type ToolPermissionLevel, type ToolPermissions } from "../../../core/permissions";
import { ClusterPermissionMatrix, type ClusterPermissionMatrixChoice } from "../../../components/ClusterPermissionMatrix";
import { localId } from "../../../core/storage";
import { addDays, compactDateTime, toDateTimeLocalInput } from "../../../core/date-time";
import { levelLabel } from "../../../core/format";
import { LazyFeatureBoundary } from "../../../components/FeatureBoundary";
import { CollaborationPanel } from "../../../components/CollaborationPanel";
import { confirmCluster } from "../../../components/cluster-dialog-service";
import { ClusterButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { SettingsStateChip } from "../../../components/SettingsStateChip";
import { ClusterTextInput } from "../../../components/ClusterTextInput";
import { ClusterTextArea } from "../../../components/ClusterTextArea";

import type { BoardWorkspacePageProps } from "../../boards/BoardWorkspacePage";
import type { WhiteboardWorkspacePageProps } from "../../whiteboards/WhiteboardWorkspacePage";

import { projectHasBuildSignals } from "../../projects/ProjectBuildsPanel";
import { PROJECT_STATUS_OPTIONS, importantBuildEntries, isExternalProject, normalizeProjectStatus, projectAssignedIds, collectBoardCards, projectCompleteness, projectHasDiscord, projectHasGit, projectSetupGaps, projectSourceMeta, projectStatusLabel, projectStatusMeta } from "../../projects/projects-utils";
import { SavedViewsToolbar } from "../../../components/SavedViewsToolbar";
import { customFieldSlug, normalizeServerCustomFieldDefinition, useServerCustomFieldDefinitions } from "../../custom-fields/custom-field-storage";
import type { User, Project, Priority, Card, Board, TimelineItem, TimelineEntry, TimelinePayload, DetailDrawerItem, QATestPlan, CustomFieldEntity, CustomFieldType, CustomFieldAccess, StudioCustomFieldDefinition, AutomationTrigger, AutomationConditionOperator, AutomationActionType, AutomationCondition, AutomationAction, StudioAutomationRule, AutomationRunRecord, AutomationQueueRecord } from "../application-models";import { BuildArtifactRegistry, ProjectBudgetPanel, QATestPlansPanel, ReleaseNotesGenerator, normalizeTestPlan } from "../../operations/modules/operations-delivery";
import { CustomFieldValuesPanel, WorkLinkManager, WorkflowOpsPanel } from "../../operations/modules/operations-workflows";
import { DetailDrawer } from "../../operations/modules/operations-admin";
import { fromDateTimeLocalInput } from "../../operations/modules/operations-foundation";

import { RelatedRecordsPanel, VersionHistoryPanel, buildProjectLinkRows, openSharedCreate, reportLifecycleStage, LazyBoardWorkspacePage, LazyTicketSystemPageFeature, LazyWhiteboardWorkspacePage } from "./application-foundation";

import { runtimeStyle } from "../../../core/runtime-style";

export function normalizeAutomationRule(rule: StudioAutomationRule): StudioAutomationRule {
  return {
    ...rule,
    conditions: rule.conditions || [],
    actions: rule.actions || [],
    priority: Math.max(1, Math.min(100, Number(rule.priority || 50))),
    projectId: rule.projectId || "",
    delayMinutes: Math.max(0, Number(rule.delayMinutes || 0)),
    maxRetries: Math.max(0, Math.min(10, Number(rule.maxRetries ?? 3))),
    stopProcessing: Boolean(rule.stopProcessing),
    enabled: rule.enabled !== false,
  };
}

export async function applyTicketAutomations(
  form: {
    type: string; severity: Priority; department: string; assigneeId: string; labels: string; title?: string; projectId?: string; dueDate?: string; customValues?: Record<string, string | boolean>;
  },
) {
  const fallback = {
    priority: form.severity, assigneeId: form.assigneeId, labels: form.labels.split(",").map((item) => item.trim()).filter(Boolean), dueDate: form.dueDate || "",
    customFieldValues: { ...(form.customValues || {}) }, matched: [] as string[], inboxSignals: [] as string[], deferredActions: [] as Array<{ ruleId: string; actionId: string }>,
  };
  try {
    const response = await api<{ ok: true; result: typeof fallback }>("/api/automation/tickets/preview", { method: "POST", body: JSON.stringify(form) });
    return response.result || fallback;
  } catch {
    return fallback;
  }
}

export function CustomFieldDefinitionsPanel() {
  const fieldStore = useServerCustomFieldDefinitions(normalizeServerCustomFieldDefinition);
  const fields = fieldStore.definitions;
  const [usageCounts, setUsageCounts] = useState<Record<string, number>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [entityFilter, setEntityFilter] = useState<CustomFieldEntity | "all">("all");
  const [statusFilter, setStatusFilter] = useState<"active" | "archived" | "all">("active");
  const emptyForm: Omit<StudioCustomFieldDefinition, "id"> = {
    label: "",
    slug: "",
    entity: "ticket",
    fieldType: "text",
    options: [],
    placeholder: "",
    helpText: "",
    showWhenFieldId: "",
    showWhenValue: "",
    required: false,
    enabled: true,
    defaultValue: "",
    filterable: true,
    viewAccess: "everyone",
    editAccess: "members",
    archivedAt: null,
  };
  const [form, setForm] = useState<Omit<StudioCustomFieldDefinition, "id">>(emptyForm);
  useEffect(() => {
    let cancelled = false;
    void Promise.all(fields.map(async (field) => [field.id, await fieldStore.usage(field.id)] as const)).then((entries) => {
      if (!cancelled) setUsageCounts(Object.fromEntries(entries));
    });
    return () => { cancelled = true; };
  }, [fields.map((field) => field.id).join("|")]);
  function persist(next: StudioCustomFieldDefinition[]) {
    const normalized = next.map(normalizeServerCustomFieldDefinition);
    fieldStore.setDefinitions(normalized);
    const previous = new Map(fields.map((field) => [field.id, JSON.stringify(normalizeServerCustomFieldDefinition(field))]));
    normalized.forEach((field) => {
      if (previous.get(field.id) !== JSON.stringify(field)) void fieldStore.save(field);
    });
  }
  function resetForm(entity: CustomFieldEntity = form.entity) {
    setEditingId(null);
    setForm({ ...emptyForm, entity });
  }
  function saveField() {
    const label = form.label.trim();
    if (!label) return;
    const now = new Date().toISOString();
    const duplicateSlug = fields.some((field) => field.id !== editingId && field.entity === form.entity && (field.slug || customFieldSlug(field.label)) === (form.slug || customFieldSlug(label)));
    const safeSlug = duplicateSlug ? `${form.slug || customFieldSlug(label)}-${Date.now().toString().slice(-4)}` : form.slug || customFieldSlug(label);
    if (editingId) {
      persist(
        fields.map((field) =>
          field.id === editingId
            ? normalizeServerCustomFieldDefinition({
                ...field,
                ...form,
                label,
                slug: safeSlug,
                updatedAt: now,
              })
            : field,
        ),
      );
    } else {
      persist([
        ...fields,
        normalizeServerCustomFieldDefinition({
          ...form,
          id: localId("field"),
          label,
          slug: safeSlug,
          createdAt: now,
          updatedAt: now,
        }),
      ]);
    }
    resetForm(form.entity);
  }
  function editField(field: StudioCustomFieldDefinition) {
    setEditingId(field.id);
    setForm({
      label: field.label,
      slug: field.slug || customFieldSlug(field.label),
      entity: field.entity,
      fieldType: field.fieldType,
      options: field.options || [],
      placeholder: field.placeholder || "",
      helpText: field.helpText || "",
      showWhenFieldId: field.showWhenFieldId || "",
      showWhenValue: field.showWhenValue || "",
      required: Boolean(field.required),
      enabled: field.enabled !== false,
      defaultValue: field.defaultValue ?? "",
      filterable: field.filterable !== false,
      viewAccess: field.viewAccess || "everyone",
      editAccess: field.editAccess || "members",
      archivedAt: field.archivedAt || null,
    });
  }
  function duplicateField(field: StudioCustomFieldDefinition) {
    const now = new Date().toISOString();
    persist([
      ...fields,
      normalizeServerCustomFieldDefinition({
        ...field,
        id: localId("field"),
        label: `${field.label} copy`,
        slug: `${field.slug || customFieldSlug(field.label)}-copy-${Date.now().toString().slice(-4)}`,
        archivedAt: null,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
  }
  function archiveField(field: StudioCustomFieldDefinition) {
    const now = new Date().toISOString();
    persist(fields.map((item) => (item.id === field.id ? { ...item, enabled: false, archivedAt: now, updatedAt: now } : item)));
    if (editingId === field.id) resetForm(field.entity);
  }
  function restoreField(field: StudioCustomFieldDefinition) {
    const now = new Date().toISOString();
    persist(fields.map((item) => (item.id === field.id ? { ...item, enabled: true, archivedAt: null, updatedAt: now } : item)));
  }
  async function purgeField(field: StudioCustomFieldDefinition) {
    const usage = usageCounts[field.id] || 0;
    if (!await confirmCluster({ title: "Permanently delete custom field?", message: `Delete ${field.label}${usage ? ` and ${usage} stored value${usage === 1 ? "" : "s"}` : ""}? This cannot be undone.`, confirmLabel: "Delete field", tone: "danger" })) return;
    void fieldStore.remove(field, true);
    setUsageCounts((current) => { const next = { ...current }; delete next[field.id]; return next; });
  }
  const filtered = fields.filter((field) => {
    if (entityFilter !== "all" && field.entity !== entityFilter) return false;
    if (statusFilter === "active" && field.archivedAt) return false;
    if (statusFilter === "archived" && !field.archivedAt) return false;
    return true;
  });
  const entityOptions: CustomFieldEntity[] = [...CLUSTER_CUSTOM_FIELD_ENTITIES];
  const fieldTypeOptions: CustomFieldType[] = [...CLUSTER_CUSTOM_FIELD_TYPES];
  const accessOptions: CustomFieldAccess[] = [...CLUSTER_CUSTOM_FIELD_ACCESS];
  const set = (values: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...values }));
  const shown = adding || Boolean(editingId);
  return <section className="sp-card custom-fields-manager-v195">
    <header><h2>Fields on cards, tickets and more</h2><span className="sp-bar">
      <ClusterNativeSelect aria-label="On" value={entityFilter} onChange={(event) => setEntityFilter(event.target.value as CustomFieldEntity | "all")}><option value="all">Everything</option>{entityOptions.map((entity) => <option key={entity} value={entity}>{levelLabel(entity)}</option>)}</ClusterNativeSelect>
      <ClusterNativeSelect aria-label="Status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}><option value="active">In use</option><option value="archived">Archived</option><option value="all">All</option></ClusterNativeSelect>
      <ClusterButton type="button" size="compact" variant={shown ? "quiet" : "primary"} onClick={() => { if (shown) { resetForm(form.entity); setAdding(false); } else setAdding(true); }}>{shown ? "Cancel" : "Add field"}</ClusterButton></span></header>
    {fieldStore.error ? <p className="sp-error" role="alert">{fieldStore.error}</p> : fieldStore.loading ? <p className="sp-note">Loading…</p> : null}
    {shown ? <div className="in-body in-edit">
      <div className="in-fields">
        <label className="is-wide"><span>Name</span><ClusterTextInput value={form.label} autoFocus onChange={(event) => set({ label: event.target.value })} placeholder="Client code" /></label>
        <label><span>On</span><ClusterNativeSelect value={form.entity} onChange={(event) => set({ entity: event.target.value as CustomFieldEntity, showWhenFieldId: "", showWhenValue: "" })}>{entityOptions.map((entity) => <option key={entity} value={entity}>{levelLabel(entity)}</option>)}</ClusterNativeSelect></label>
        <label><span>Kind</span><ClusterNativeSelect value={form.fieldType} onChange={(event) => set({ fieldType: event.target.value as CustomFieldType, options: ["select", "multi-select"].includes(event.target.value) ? form.options : [] })}>{fieldTypeOptions.map((type) => <option key={type} value={type}>{levelLabel(type)}</option>)}</ClusterNativeSelect></label>
        {["select", "multi-select", "department"].includes(form.fieldType) ? <label className="is-wide"><span>Choices, separated by commas</span><ClusterTextInput value={(form.options || []).join(", ")} onChange={(event) => set({ options: event.target.value.split(",").map((item) => item.trim()).filter(Boolean) })} placeholder="Internal, External, Client" /></label> : null}
      </div>
      <details className="in-more"><summary>More options</summary><div className="in-fields">
        <label><span>Starts as</span><ClusterTextInput value={String(form.defaultValue ?? "")} onChange={(event) => set({ defaultValue: event.target.value })} /></label>
        <label><span>Example inside the field</span><ClusterTextInput value={form.placeholder || ""} onChange={(event) => set({ placeholder: event.target.value })} /></label>
        <label className="is-wide"><span>Help under the field</span><ClusterTextInput value={form.helpText || ""} onChange={(event) => set({ helpText: event.target.value })} /></label>
        <label><span>Only show when</span><ClusterNativeSelect value={form.showWhenFieldId || ""} onChange={(event) => set({ showWhenFieldId: event.target.value })}><option value="">Always</option>{fields.filter((field) => field.id !== editingId && field.entity === form.entity && !field.archivedAt).map((field) => <option key={field.id} value={field.id}>{field.label}</option>)}</ClusterNativeSelect></label>
        {form.showWhenFieldId ? <label><span>is</span><ClusterTextInput value={form.showWhenValue || ""} onChange={(event) => set({ showWhenValue: event.target.value })} /></label> : null}
        <label><span>Who sees it</span><ClusterNativeSelect value={form.viewAccess || "everyone"} onChange={(event) => set({ viewAccess: event.target.value as CustomFieldAccess })}>{accessOptions.map((access) => <option key={access} value={access}>{levelLabel(access)}</option>)}</ClusterNativeSelect></label>
        <label><span>Who changes it</span><ClusterNativeSelect value={form.editAccess || "members"} onChange={(event) => set({ editAccess: event.target.value as CustomFieldAccess })}>{accessOptions.map((access) => <option key={access} value={access}>{levelLabel(access)}</option>)}</ClusterNativeSelect></label>
        <label><span>Key, for imports and the API</span><ClusterTextInput value={form.slug || ""} onChange={(event) => set({ slug: customFieldSlug(event.target.value) })} placeholder={customFieldSlug(form.label) || "client-code"} /></label>
      </div></details>
      <div className="sp-bar"><label className="in-check"><ClusterInput type="checkbox" checked={Boolean(form.required)} onChange={(event) => set({ required: event.target.checked })} /> Required</label>
        <label className="in-check"><ClusterInput type="checkbox" checked={form.filterable !== false} onChange={(event) => set({ filterable: event.target.checked })} /> Can filter by it</label>
        <ClusterButton type="button" variant="primary" disabled={!form.label.trim()} onClick={() => { saveField(); setAdding(false); }}>{editingId ? "Save" : "Add field"}</ClusterButton></div>
    </div> : null}
    {filtered.length ? <ul className="ao-rows">{filtered.map((field) => { const usage = usageCounts[field.id] || 0; return <li key={field.id}><div className="ao-row ao-row--plain">
      <span className="ao-row__main"><b>{field.label}</b><small>{levelLabel(field.entity)} · {levelLabel(field.fieldType)}{field.required ? " · required" : ""}{usage ? ` · filled in ${usage} time${usage === 1 ? "" : "s"}` : ""}</small></span>
      <span className="ao-row__end">{field.archivedAt ? <small>Archived</small> : <ClusterButton type="button" size="compact" variant="secondary" onClick={() => editField(field)}>Edit</ClusterButton>}
        <ClusterActionMenu label={`${field.label} actions`} iconOnly items={[{ id: "copy", label: "Duplicate", icon: "copy", onSelect: () => duplicateField(field) }, ...(field.archivedAt ? [{ id: "restore", label: "Bring back", icon: "refresh" as const, onSelect: () => restoreField(field) }, { id: "delete", label: "Delete for good", icon: "trash" as const, danger: true, onSelect: () => purgeField(field) }] : [{ id: "archive", label: "Archive", icon: "archive" as const, onSelect: () => archiveField(field) }])]} /></span>
    </div></li>; })}</ul> : fieldStore.loading ? null : <p className="sp-note">{statusFilter === "archived" ? "Nothing archived." : "No fields yet."}</p>}
  </section>;
}

export function automationCustomFieldAssignment(value: string) {
  const [fieldId, ...rest] = value.split("::");
  return { fieldId: fieldId.trim(), value: rest.join("::").trim() };
}

export function automationActionLabel(action: AutomationAction, fields: StudioCustomFieldDefinition[]) {
  if (action.type === "set_custom_field") {
    const assignment = automationCustomFieldAssignment(action.value);
    const field = fields.find((item) => item.id === assignment.fieldId);
    return `set ${field?.label || assignment.fieldId || "custom field"} to ${assignment.value || "empty"}`;
  }
  return `${action.type.replace(/_/g, " ")}${action.value ? ` ${action.value}` : ""}`;
}

export function AutomationRulesPanel() {
  const customFieldDefinitionStore = useServerCustomFieldDefinitions(normalizeServerCustomFieldDefinition);
  const [rules, setRules] = useState<StudioAutomationRule[]>([]);
  const [ruleRevision, setRuleRevision] = useState(0);
  const [runs, setRuns] = useState<AutomationRunRecord[]>([]);
  const [jobs, setJobs] = useState<AutomationQueueRecord[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [testInput, setTestInput] = useState({
    type: "Task",
    severity: "medium" as Priority,
    department: "Production",
    projectId: "",
    title: "Sample ticket",
  });
  const [testResult, setTestResult] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [conditionDraft, setConditionDraft] = useState({
    field: "type",
    operator: "equals" as AutomationConditionOperator,
    value: "",
  });
  const [actionDraft, setActionDraft] = useState({
    type: "add_label" as AutomationActionType,
    value: "",
  });
  const emptyForm: Omit<StudioAutomationRule, "id" | "createdAt"> = {
    name: "",
    trigger: "ticket_created",
    conditions: [],
    actions: [],
    priority: 50,
    projectId: "",
    delayMinutes: 0,
    maxRetries: 3,
    stopProcessing: false,
    enabled: true,
  };
  const [form, setForm] = useState(emptyForm);
  const fields = customFieldDefinitionStore.definitions.filter((field) => !field.archivedAt && field.enabled !== false);
  async function loadAutomationState() {
    const [ruleResult, runResult, jobResult] = await Promise.all([
      api<{ ok: true; rules: StudioAutomationRule[]; revision: number }>("/api/automation/rules"),
      api<{ ok: true; runs: AutomationRunRecord[] }>("/api/automation/runs?limit=200"),
      api<{ ok: true; jobs: AutomationQueueRecord[] }>("/api/automation/jobs?limit=200"),
    ]);
    setRules((ruleResult.rules || []).map(normalizeAutomationRule));
    setRuleRevision(Number(ruleResult.revision || 0));
    setRuns(runResult.runs || []);
    setJobs(jobResult.jobs || []);
  }
  useEffect(() => {
    api<Project[]>("/api/projects").then(setProjects).catch(() => setProjects([]));
    loadAutomationState().catch(() => undefined);
  }, []);
  async function persist(next: StudioAutomationRule[]) {
    const normalized = next.map(normalizeAutomationRule);
    setRules(normalized);
    try {
      const result = await api<{ ok: true; rules: StudioAutomationRule[]; revision: number }>("/api/automation/rules", {
        method: "PUT",
        body: JSON.stringify({ rules: normalized, expectedRevision: ruleRevision }),
      });
      setRules((result.rules || normalized).map(normalizeAutomationRule));
      setRuleRevision(Number(result.revision || ruleRevision + 1));
    } catch {
      await loadAutomationState().catch(() => undefined);
    }
  }
  function resetForm(trigger: AutomationTrigger = form.trigger) {
    setEditingId(null);
    setForm({ ...emptyForm, trigger });
    setConditionDraft({ field: "type", operator: "equals", value: "" });
    setActionDraft({ type: "add_label", value: "" });
  }
  function saveRule() {
    if (!form.name?.trim() || !(form.actions || []).length) return;
    const now = new Date().toISOString();
    if (editingId) {
      persist(
        rules.map((rule) =>
          rule.id === editingId
            ? normalizeAutomationRule({
                ...rule,
                ...form,
                name: form.name?.trim() || rule.name,
                updatedAt: now,
              })
            : rule,
        ),
      );
    } else {
      persist([
        ...rules,
        normalizeAutomationRule({
          ...form,
          id: localId("automation"),
          name: form.name?.trim() || "Automation",
          createdAt: now,
        }),
      ]);
    }
    resetForm(form.trigger);
  }
  function editRule(rule: StudioAutomationRule) {
    const normalized = normalizeAutomationRule(rule);
    setEditingId(rule.id);
    setForm({
      name: normalized.name,
      trigger: normalized.trigger,
      conditions: normalized.conditions || [],
      actions: normalized.actions || [],
      priority: normalized.priority,
      projectId: normalized.projectId || "",
      delayMinutes: normalized.delayMinutes,
      maxRetries: normalized.maxRetries,
      stopProcessing: normalized.stopProcessing,
      enabled: normalized.enabled,
      updatedAt: normalized.updatedAt,
    });
  }
  function duplicateRule(rule: StudioAutomationRule) {
    const now = new Date().toISOString();
    persist([
      ...rules,
      normalizeAutomationRule({
        ...rule,
        id: localId("automation"),
        name: `${rule.name} copy`,
        enabled: false,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
  }
  async function removeRule(rule: StudioAutomationRule) {
    if (!await confirmCluster({ title: `Delete ${rule.name}?`, message: "It stops running straight away.", confirmLabel: "Delete", tone: "danger" })) return;
    await persist(rules.filter((item) => item.id !== rule.id));
  }
  function addCondition() {
    if (!conditionDraft.field) return;
    setForm((prev) => ({
      ...prev,
      conditions: [...(prev.conditions || []), { id: localId("condition"), ...conditionDraft }],
    }));
    setConditionDraft({
      field: conditionDraft.field,
      operator: "equals",
      value: "",
    });
  }
  function addAction() {
    if (!actionDraft.type) return;
    setForm((prev) => ({
      ...prev,
      actions: [...(prev.actions || []), { id: localId("action"), ...actionDraft }],
    }));
    setActionDraft({ type: actionDraft.type, value: "" });
  }
  async function testRules() {
    const result = await api<{ ok: true; result: { matched: string[]; priority: Priority; assigneeId: string; dueDate?: string; labels: string[] } }>("/api/automation/tickets/preview", {
      method: "POST",
      body: JSON.stringify({ ...testInput, labels: "", assigneeId: "", customValues: {} }),
    }).catch(() => null);
    const matched = result?.result?.matched || [];
    setTestResult(matched.length ? `${matched.length} rule${matched.length === 1 ? "" : "s"} would run: ${matched.join(", ")}. Resulting priority: ${result?.result?.priority || testInput.severity}.` : "No enabled rules matched this sample.");
  }
  async function runQueue(force = false, jobId?: string) {
    await api("/api/automation/jobs/run", { method: "POST", body: JSON.stringify({ force, jobId }) });
    await loadAutomationState();
  }
  async function cancelJob(jobId: string) {
    await api(`/api/automation/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
    await loadAutomationState();
  }
  async function clearCompletedJobs() {
    await api("/api/automation/jobs/completed", { method: "DELETE" });
    await loadAutomationState();
  }
  const triggerOptions: AutomationTrigger[] = [...CLUSTER_STUDIO_AUTOMATION_TRIGGERS];
  const actionOptions: AutomationActionType[] = [...CLUSTER_STUDIO_AUTOMATION_ACTION_TYPES];
  const set = (values: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...values }));
  const words = (value: string) => { const text = value.replace(/_/g, " "); return text[0].toUpperCase() + text.slice(1); };
  const operatorWords = (operator: string) => operator === "not_equals" ? "is not" : operator === "equals" ? "is" : operator === "in" ? "is one of" : operator.replace(/_/g, " ");
  const conditionFields = [{ id: "type", label: "Ticket type" }, { id: "priority", label: "Priority" }, { id: "department", label: "Department" }, { id: "title", label: "Title" }, { id: "projectId", label: "Project ID" }, ...fields.filter((field) => field.entity === "ticket").map((field) => ({ id: `custom.${field.id}`, label: field.label }))];
  const shown = adding || Boolean(editingId);
  const waiting = jobs.filter((job) => ["pending", "failed", "running"].includes(job.status));
  const failed = jobs.filter((job) => job.status === "failed").length;
  function close() { resetForm(form.trigger); setAdding(false); }
  return <div className="sp">
    <section className="sp-card automation-manager-v195">
      <header><h2>Rules</h2><ClusterButton type="button" size="compact" variant={shown ? "quiet" : "primary"} onClick={() => { if (shown) close(); else setAdding(true); }}>{shown ? "Cancel" : "Add rule"}</ClusterButton></header>
      {shown ? <div className="in-body in-edit">
        <div className="in-fields">
          <label className="is-wide"><span>Name</span><ClusterTextInput value={form.name || ""} autoFocus onChange={(event) => set({ name: event.target.value })} placeholder="Route urgent requests" /></label>
          <label><span>When</span><ClusterNativeSelect value={form.trigger} onChange={(event) => set({ trigger: event.target.value as AutomationTrigger })}>{triggerOptions.map((trigger) => <option key={trigger} value={trigger}>{words(trigger)}</option>)}</ClusterNativeSelect></label>
          <label><span>In</span><ClusterNativeSelect value={form.projectId || ""} onChange={(event) => set({ projectId: event.target.value })}><option value="">All projects</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</ClusterNativeSelect></label>
        </div>
        <div className="in-chain"><b>If</b>
          {(form.conditions || []).map((condition) => <span className="in-chip" key={condition.id}>{conditionFields.find((field) => field.id === condition.field)?.label || condition.field} {operatorWords(condition.operator)} {condition.value}<ClusterButton type="button" size="compact" variant="quiet" aria-label="Remove condition" onClick={() => set({ conditions: (form.conditions || []).filter((item) => item.id !== condition.id) })}><ClusterIcon name="close" /></ClusterButton></span>)}
          {(form.conditions || []).length ? null : <span className="sp-note">Always</span>}
          <ClusterNativeSelect aria-label="Check" value={conditionDraft.field} onChange={(event) => setConditionDraft((prev) => ({ ...prev, field: event.target.value }))}>{conditionFields.map((field) => <option key={field.id} value={field.id}>{field.label}</option>)}</ClusterNativeSelect>
          <ClusterNativeSelect aria-label="How" value={conditionDraft.operator} onChange={(event) => setConditionDraft((prev) => ({ ...prev, operator: event.target.value as AutomationConditionOperator }))}>{CLUSTER_STUDIO_AUTOMATION_CONDITION_OPERATORS.map((operator) => <option key={operator} value={operator}>{operatorWords(operator)}</option>)}</ClusterNativeSelect>
          {["is_empty", "is_not_empty"].includes(conditionDraft.operator) ? null : <ClusterTextInput aria-label="Value" value={conditionDraft.value} onChange={(event) => setConditionDraft((prev) => ({ ...prev, value: event.target.value }))} placeholder="Value" />}
          <ClusterButton type="button" size="compact" variant="secondary" onClick={addCondition}>Add</ClusterButton></div>
        <div className="in-chain"><b>Then</b>
          {(form.actions || []).map((action) => <span className="in-chip" key={action.id}>{automationActionLabel(action, fields)}<ClusterButton type="button" size="compact" variant="quiet" aria-label="Remove action" onClick={() => set({ actions: (form.actions || []).filter((item) => item.id !== action.id) })}><ClusterIcon name="close" /></ClusterButton></span>)}
          <ClusterNativeSelect aria-label="Do" value={actionDraft.type} onChange={(event) => setActionDraft({ type: event.target.value as AutomationActionType, value: "" })}>{actionOptions.map((action) => <option key={action} value={action}>{words(action)}</option>)}</ClusterNativeSelect>
          {actionDraft.type === "set_custom_field" ? <>
            <ClusterNativeSelect aria-label="Field" value={automationCustomFieldAssignment(actionDraft.value).fieldId} onChange={(event) => setActionDraft((prev) => ({ ...prev, value: `${event.target.value}::${automationCustomFieldAssignment(prev.value).value}` }))}><option value="">Choose a field</option>{fields.filter((field) => field.entity === "ticket").map((field) => <option key={field.id} value={field.id}>{field.label}</option>)}</ClusterNativeSelect>
            <ClusterTextInput aria-label="Set to" value={automationCustomFieldAssignment(actionDraft.value).value} onChange={(event) => setActionDraft((prev) => ({ ...prev, value: `${automationCustomFieldAssignment(prev.value).fieldId}::${event.target.value}` }))} placeholder="Set to" />
          </> : <ClusterTextInput aria-label="Value" value={actionDraft.value} onChange={(event) => setActionDraft((prev) => ({ ...prev, value: event.target.value }))} placeholder={actionDraft.type === "set_due_offset" ? "Days from now" : actionDraft.type === "assign_user" ? "Username" : "Value"} />}
          <ClusterButton type="button" size="compact" variant="secondary" onClick={addAction}>Add</ClusterButton></div>
        <details className="in-more"><summary>More options</summary><div className="in-fields">
          <label><span>Wait, in minutes</span><ClusterTextInput type="number" min="0" value={form.delayMinutes || 0} onChange={(event) => set({ delayMinutes: Number(event.target.value) || 0 })} /></label>
          <label><span>Tries again up to</span><ClusterTextInput type="number" min="0" max="10" value={form.maxRetries ?? 3} onChange={(event) => set({ maxRetries: Number(event.target.value) || 0 })} /></label>
          <label><span>Order, highest first (1 to 100)</span><ClusterTextInput type="number" min="1" max="100" value={form.priority || 50} onChange={(event) => set({ priority: Number(event.target.value) || 1 })} /></label>
          <span className="in-check"><ClusterInput type="checkbox" aria-label="Skip the rules after this one" checked={Boolean(form.stopProcessing)} onChange={(event) => set({ stopProcessing: event.target.checked })} /> Skip the rules after this one</span>
        </div></details>
        <div className="sp-bar"><ClusterButton type="button" variant="primary" disabled={!form.name?.trim() || !(form.actions || []).length} onClick={() => { saveRule(); setAdding(false); }}>{editingId ? "Save" : "Add rule"}</ClusterButton></div>
      </div> : null}
      {rules.length ? <ul className="ao-rows">{[...rules].sort((a, b) => Number(b.priority || 50) - Number(a.priority || 50)).map((rule) => <li key={rule.id}><div className="ao-row ao-row--plain">
        <span className="ao-row__main"><b>{rule.name}</b><small>{words(rule.trigger)}{(rule.conditions || []).length ? ` · if ${(rule.conditions || []).map((condition) => `${conditionFields.find((field) => field.id === condition.field)?.label.toLowerCase() || condition.field} ${operatorWords(condition.operator)} ${condition.value}`.trim()).join(" and ")}` : ""} · {(rule.actions || []).map((action) => automationActionLabel(action, fields)).join(", ")}{rule.projectId ? ` · ${projects.find((project) => project.id === rule.projectId)?.name || "one project"}` : ""}{rule.delayMinutes ? ` · after ${rule.delayMinutes} min` : ""}</small></span>
        <span className="ao-row__end">
          <ClusterButton type="button" size="compact" variant="secondary" onClick={() => editRule(rule)}>Edit</ClusterButton>
          <ClusterActionMenu label={`${rule.name} actions`} iconOnly items={[{ id: "copy", label: "Duplicate", icon: "copy", onSelect: () => duplicateRule(rule) }, { id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: () => void removeRule(rule) }]} />
          <ClusterToggle aria-label={`${rule.name} on`} checked={rule.enabled} onCheckedChange={(next) => void persist(rules.map((item) => item.id === rule.id ? { ...item, enabled: next, updatedAt: new Date().toISOString() } : item))} /></span>
      </div></li>)}</ul> : <p className="sp-note">No rules yet.</p>}
    </section>
    <section className="sp-card">
      <header><h2>Try the rules on a ticket</h2></header>
      <div className="in-fields">
        <label><span>Type</span><ClusterTextInput value={testInput.type} onChange={(event) => setTestInput((prev) => ({ ...prev, type: event.target.value }))} /></label>
        <label><span>Priority</span><ClusterNativeSelect value={testInput.severity} onChange={(event) => setTestInput((prev) => ({ ...prev, severity: event.target.value as Priority }))}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option></ClusterNativeSelect></label>
        <label><span>Department</span><ClusterTextInput value={testInput.department} onChange={(event) => setTestInput((prev) => ({ ...prev, department: event.target.value }))} /></label>
        <label><span>Project</span><ClusterNativeSelect value={testInput.projectId} onChange={(event) => setTestInput((prev) => ({ ...prev, projectId: event.target.value }))}><option value="">None</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</ClusterNativeSelect></label>
        <ClusterButton type="button" variant="secondary" onClick={() => void testRules()}>Try it</ClusterButton>
      </div>
      {testResult ? <p className="sp-note" role="status">{testResult}</p> : null}
    </section>
    {waiting.length ? <section className="sp-card">
      <header><h2>Waiting{failed ? <span className="ao-pill" data-tone="danger">{failed} failed</span> : null}</h2><ClusterButton type="button" size="compact" variant="secondary" onClick={() => void runQueue(true)}>Run all now</ClusterButton></header>
      <ul className="ao-rows">{waiting.slice(0, 12).map((job) => <li key={job.id}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{job.ruleName}</b><small title={job.lastError || undefined}>{job.entityLabel} · {automationActionLabel(job.action, fields)} · {job.lastError || compactDateTime(job.scheduledFor)}</small></span>
        <span className="ao-row__end">{job.status === "running" ? <small>Running</small> : <ClusterButton type="button" size="compact" variant="secondary" onClick={() => void runQueue(true, job.id)}>Run now</ClusterButton>}<ClusterButton type="button" size="compact" variant="quiet" onClick={() => void cancelJob(job.id)}>Cancel</ClusterButton></span></div></li>)}</ul>
    </section> : null}
    {runs.length ? <section className="sp-card">
      <header><h2>What ran</h2>{jobs.length > waiting.length ? <ClusterButton type="button" size="compact" variant="quiet" onClick={() => void clearCompletedJobs()}>Clear finished</ClusterButton> : null}</header>
      <ul className="ao-rows">{runs.slice(0, 12).map((run) => <li key={run.id}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{run.ruleName}</b><small>{run.entityLabel} · {run.result}</small></span><span className="ao-row__end"><small>{compactDateTime(run.createdAt)}</small></span></div></li>)}</ul>
    </section> : null}
  </div>;
}

export const STUDIO_PERMISSION_GROUPS: Array<{ label: string; description: string; tools: ToolPermissionKey[] }> = [
  {
    label: "Personal workspace",
    description: "The member's own queue, inbox, calendar, schedule, and account preferences.",
    tools: ["mywork", "inbox", "calendar", "scheduler", "settings"],
  },
  {
    label: "Project production",
    description: "Project pages and the tools used to plan, create, review, and deliver work.",
    tools: ["projects", "boards", "whiteboards", "timeline", "builds", "qa", "tickets"],
  },
  {
    label: "Content and assets",
    description: "Studio files, media, reusable resources, and curated packet content.",
    tools: ["viewer", "library", "packets"],
  },
  {
    label: "Studio assets and source",
    description: "Inventory, protected Vault access, and source control.",
    tools: ["inventory", "vault", "sourceControl"],
  },
  {
    label: "Studio administration",
    description: "People, activity, integrations, and protected configuration surfaces.",
    tools: ["people", "activity", "integrations", "serverConfig"],
  },
];

/** Inherit is a real draft choice, not equivalent to explicit No access. */
const PERMISSION_MATRIX_CHOICES: readonly ClusterPermissionMatrixChoice<ToolPermissionLevel | "inherit">[] = [
  { value: "inherit", label: "Inherit", description: "Use the current baseline from the parent policy and role preset." },
  ...TOOL_LEVEL_OPTIONS.map((level) => ({
    value: level,
    label: level === "none" ? "None" : level[0].toUpperCase() + level.slice(1),
    description: level === "none" ? "Explicitly disable access." : "Set explicit " + level + " access.",
  })),
];

export function StudioPermissionEditor({
  permissions,
  inherited,
  onChange,
  readOnly = false,
}: {
  permissions?: ToolPermissions;
  inherited: ToolPermissions;
  onChange: (tool: ToolPermissionKey, level: ToolPermissionLevel | "inherit") => void;
  readOnly?: boolean;
}) {
  return (
    <div className="studio-permission-editor-v272">
      <ClusterPermissionMatrix<ToolPermissionKey, ToolPermissionLevel | "inherit">
        label="Studio tool permission overrides"
        groups={STUDIO_PERMISSION_GROUPS.map((group) => ({
          id: group.label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          label: group.label,
          description: group.description,
          rows: group.tools.map((toolKey) => {
            const tool = TOOL_PERMISSION_OPTIONS.find((item) => item.key === toolKey);
            return { key: toolKey, label: tool?.label || toolKey, description: tool?.description };
          }),
        }))}
        choices={PERMISSION_MATRIX_CHOICES}
        value={permissions}
        inherited={inherited}
        onChange={onChange}
        readOnly={readOnly}
        inheritValue="inherit"
        fallbackEffective="none"
      />
    </div>
  );
}
