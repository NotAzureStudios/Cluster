import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { CLUSTER_ADMIN_CONFIGURABLE_TOOL_IDS, CLUSTER_TOOL_PERMISSION_MANIFEST, CLUSTER_TOOL_SETTING_KEYS, clusterToolNumericRange, clusterToolStudioChangeImpact, type ClusterAdminConfigurableToolId, type ClusterSettingPrecondition } from "@cluster/shared";
import { api, apiErrorText } from "../../core/api";
import { getToolLevel, type ToolPermissionKey, type ToolPermissionLevel } from "../../core/permissions";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSettingsRow } from "../../components/ClusterSettingsPrimitives";
import { ClusterTimezoneSelect } from "../../components/ClusterTimezoneSelect";
import { ClusterToggle } from "../../components/ClusterToggle";
import { SettingsWorkspaceShell } from "../../components/SettingsWorkspaceShell";
import { SettingsLoadingState } from "../../components/LoadingState";
import { confirmCluster } from "../../components/cluster-dialog-service";
import type { Project, UserActivitySummary } from "../application/application-models";
import "./admin-ops.css";
import "../settings/settings-pages.css";

export type ToolKey = ClusterAdminConfigurableToolId;
type Operation = { id: string; label: string; danger?: boolean; requiresDays?: boolean; defaultDays?: number };
type Tool = { key: ToolKey; status: "operational" | "degraded" | "disabled"; config: Record<string, any>; expectedSettings: Record<string, ClusterSettingPrecondition> | null; runtime: { detail: string }; operations: Operation[] };
type Field = { field: string; label: string; hint?: string } & ({ kind: "toggle" } | { kind: "number"; unit: string } | { kind: "text" } | { kind: "zone" } | { kind: "choice"; options: Array<[string, string]> });

const SourceControl = lazy(() => import("./ProductionIntegrationAdminPages").then((module) => ({ default: module.SourceControlAdminPage })));
const RecordedHours = lazy(() => import("../application/modules/application-admin-workspaces").then((module) => ({ default: module.RecordedHoursAdmin })));

const ICONS: Record<ToolKey, ClusterIconName> = { timeline: "timeline", tickets: "ticket", calendar: "calendar", scheduler: "clock", library: "library", packets: "copy", youtube: "video", contacts: "book", whiteboards: "whiteboard" };
const VIEWS: Array<[string, string]> = [["agenda", "Agenda"], ["day", "Day"], ["week", "Week"], ["month", "Month"]];
const FIELDS: Record<ToolKey, Field[]> = {
  timeline: [
    { field: "includeDueDates", label: "Card and project due dates", kind: "toggle" },
    { field: "includeCalendar", label: "Calendar events", kind: "toggle" },
    { field: "includeSchedule", label: "Scheduled work", kind: "toggle" },
  ],
  tickets: [
    { field: "requireProject", label: "Every ticket needs a project", kind: "toggle" },
    { field: "autoAssignCreator", label: "Assign it to whoever made it", hint: "When nobody else is chosen.", kind: "toggle" },
  ],
  calendar: [
    { field: "defaultView", label: "Opens on", kind: "choice", options: VIEWS },
    { field: "weekStartsMonday", label: "Weeks start on Monday", kind: "toggle" },
    { field: "includeDueCards", label: "Show card due dates", kind: "toggle" },
  ],
  scheduler: [
    { field: "requireProject", label: "Time needs a project", kind: "toggle" },
    { field: "allowManualEntries", label: "People can add time by hand", hint: "Managers always can.", kind: "toggle" },
    { field: "resourcePlanningEnabled", label: "Rooms and equipment", kind: "toggle" },
    { field: "conflictWarnings", label: "Warn about double bookings", kind: "toggle" },
    { field: "calendarMirrorDefault", label: "Copy shifts to the calendar", kind: "toggle" },
    { field: "autoCloseHours", label: "A timer is forgotten after", kind: "number", unit: "hours" },
    { field: "timezone", label: "Studio time zone", hint: "Used everywhere, not just here.", kind: "zone" },
  ],
  library: [
    { field: "maxUploadMb", label: "Largest upload", kind: "number", unit: "MB" },
    { field: "allowExternalLinks", label: "Links to other sites", kind: "toggle" },
    { field: "allowYoutube", label: "YouTube videos", kind: "toggle" },
    { field: "allowModelPreviews", label: "3D previews", kind: "toggle" },
    { field: "allowBlendPreviews", label: "Blender previews", kind: "toggle" },
    { field: "modelPreviewMaxMb", label: "Largest 3D file to preview", kind: "number", unit: "MB" },
    { field: "tagPresetCsv", label: "Suggested tags", kind: "text" },
    { field: "desktopMountPolicy", label: "Library in File Explorer", kind: "choice", options: [["user-choice", "Each person chooses"], ["required", "Always on"], ["disabled", "Off"]] },
    { field: "desktopMountReadOnly", label: "Read-only in File Explorer", kind: "toggle" },
    { field: "sensitiveOfflineCachePolicy", label: "Sensitive files kept on PCs", kind: "choice", options: [["disabled", "Never"], ["protected", "Encrypted"]] },
  ],
  packets: [
    { field: "defaultView", label: "Opens as", kind: "choice", options: [["grid", "Grid"], ["list", "List"]] },
    { field: "featuredLimit", label: "Featured at most", kind: "number", unit: "packets" },
    { field: "showDescriptions", label: "Show descriptions", kind: "toggle" },
    { field: "allowPdf", label: "PDFs", kind: "toggle" },
    { field: "allowYoutube", label: "YouTube videos", kind: "toggle" },
    { field: "allowExternalLinks", label: "Links to other sites", kind: "toggle" },
    { field: "rootName", label: "Library folder", hint: "Each folder inside it is a packet.", kind: "text" },
  ],
  youtube: [],
  contacts: [{ field: "allowShared", label: "Contacts can be shared with the studio", kind: "toggle" }],
  whiteboards: [
    { field: "defaultWidth", label: "New board width", kind: "number", unit: "px" },
    { field: "defaultHeight", label: "New board height", kind: "number", unit: "px" },
  ],
};
const LEVELS: Array<[ToolPermissionLevel, string]> = [["none", "Can't use it"], ["view", "View"], ["edit", "Edit"], ["manage", "Manage"]];
const TIME_KINDS = ["work", "meeting", "admin", "research", "support", "other"];

/** Admin → Tools: turn a tool on or off, set it up, and choose who uses it. Changes save as they're made. */
export function ToolsAdminPage({ projects, section, onSectionChange }: { projects: Project[]; section?: string | null; onSectionChange: (section?: string) => void }) {
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [users, setUsers] = useState<UserActivitySummary[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState("");
  const repositories = section === "source-control";
  async function load() {
    try {
      const [list, people] = await Promise.all([api<{ tools: Tool[] }>("/api/admin/tools"), api<UserActivitySummary[]>("/api/users")]);
      setTools(list.tools); setUsers(people); setStatus("");
    } catch (error) { setStatus(apiErrorText(error)); }
  }
  useEffect(() => { if (!repositories) void load(); }, [repositories]);

  /** One field at a time, against the value this page loaded, so nobody else's change is overwritten. */
  async function save(tool: Tool, field: string, value: unknown) {
    const key = CLUSTER_TOOL_SETTING_KEYS[tool.key][field], before = tool.expectedSettings?.[key];
    if (!before) { setStatus("Reload this page, then try again."); return; }
    setBusy(tool.key);
    try {
      const result = await api<Pick<Tool, "config" | "expectedSettings" | "runtime">>(`/api/admin/tools/${tool.key}`, { method: "PUT", body: JSON.stringify({ config: { ...tool.config, [field]: value }, expectedSettings: { [key]: before }, acknowledgeStudioChanges: clusterToolStudioChangeImpact(tool.key, [key]).length > 0 }) });
      setTools((list) => list && list.map((item) => item.key === tool.key ? { ...item, ...result, status: result.config.enabled === false ? "disabled" : item.status === "degraded" ? "degraded" : "operational" } : item));
      setStatus("");
      window.dispatchEvent(new CustomEvent("cluster-tool-settings-changed", { detail: { tool: tool.key, config: result.config } }));
    } catch (error) { await load(); setStatus(apiErrorText(error)); }
    finally { setBusy(""); }
  }

  if (repositories) return <Suspense fallback={<SettingsLoadingState label="Loading repositories" />}><SourceControl /></Suspense>;
  return <SettingsWorkspaceShell className="tools-admin" title="Tools" navLabel="Tools" activeId="all" onChange={() => undefined} items={[]} status={status}>
    {!tools ? <SettingsLoadingState label="Loading tools" /> : <ul className="in-list">{CLUSTER_ADMIN_CONFIGURABLE_TOOL_IDS.map((id) => {
      const tool = tools.find((item) => item.key === id), label = CLUSTER_TOOL_PERMISSION_MANIFEST[id].label;
      if (!tool) return null;
      const open = section === id, on = tool.config.enabled !== false;
      return <li className="in-row" key={id} data-open={open || undefined} data-off={!on || undefined}>
        <div>
          <button type="button" className="in-row__open" aria-expanded={open} onClick={() => onSectionChange(open ? undefined : id)}>
            <ClusterIcon name={ICONS[id]} aria-hidden="true" /><span><b>{label}</b><small>{on ? tool.runtime.detail : "Off for everyone"}</small></span><ClusterIcon name={open ? "chevron-up" : "chevron-down"} aria-hidden="true" />
          </button>
          <ClusterToggle checked={on} disabled={busy === id} aria-label={`${label} on`} onCheckedChange={(next) => void save(tool, "enabled", next)} />
        </div>
        {open ? <ToolBody key={id} tool={tool} label={label} busy={busy === id} projects={projects} users={users} onSave={(field, value) => save(tool, field, value)} onUsers={load} /> : null}
      </li>;
    })}</ul>}
  </SettingsWorkspaceShell>;
}

function ToolBody({ tool, label, busy, projects, users, onSave, onUsers }: { tool: Tool; label: string; busy: boolean; projects: Project[]; users: UserActivitySummary[]; onSave: (field: string, value: unknown) => Promise<void>; onUsers: () => Promise<void> }) {
  const [view, setView] = useState<"settings" | "people" | "upkeep" | "hours">(FIELDS[tool.key].length ? "settings" : "people");
  const views: Array<{ value: typeof view; label: string }> = [
    ...(FIELDS[tool.key].length ? [{ value: "settings" as const, label: "Settings" }] : []), { value: "people", label: "Who can use it" },
    ...(tool.operations.length ? [{ value: "upkeep" as const, label: "Clean up" }] : []), ...(tool.key === "scheduler" ? [{ value: "hours" as const, label: "Recorded hours" }] : []),
  ];
  return <div className="in-body">
    <div className="sp-bar"><ClusterSegmentedControl value={view} onChange={setView} label={label} options={views} />{tool.key === "youtube" ? <a className="sp-note" href="#integrations/youtube">Connect channels in Integrations</a> : null}</div>
    {view === "settings" ? <>
      <div className="in-settings">{FIELDS[tool.key].map((field) => <ClusterSettingsRow key={field.field} label={field.label} description={field.hint}><Control tool={tool.key} field={field} value={tool.config[field.field]} disabled={busy} onSave={(value) => void onSave(field.field, value)} /></ClusterSettingsRow>)}</div>
      {tool.key === "calendar" ? <ProjectCalendarView projects={projects} /> : null}
      {tool.key === "scheduler" ? <Billable config={tool.config} projects={projects} disabled={busy} onSave={onSave} /> : null}
    </> : null}
    {view === "people" ? <People tool={tool.key} users={users} onChanged={onUsers} /> : null}
    {view === "upkeep" ? <Upkeep tool={tool} label={label} /> : null}
    {view === "hours" ? <Suspense fallback={<p className="sp-note">Loading…</p>}><RecordedHours projects={projects} users={users} /></Suspense> : null}
  </div>;
}

function Control({ tool, field, value, disabled, onSave }: { tool: ToolKey; field: Field; value: any; disabled: boolean; onSave: (value: unknown) => void }) {
  const [text, setText] = useState(String(value ?? ""));
  useEffect(() => setText(String(value ?? "")), [value]);
  if (field.kind === "toggle") return <ClusterToggle checked={Boolean(value)} disabled={disabled} aria-label={field.label} onCheckedChange={onSave} />;
  if (field.kind === "choice") return <ClusterNativeSelect aria-label={field.label} value={String(value)} disabled={disabled} onChange={(event) => onSave(event.target.value)}>{field.options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</ClusterNativeSelect>;
  if (field.kind === "zone") return <ClusterTimezoneSelect ariaLabel={field.label} value={String(value)} disabled={disabled} onChange={onSave} />;
  const range = field.kind === "number" ? clusterToolNumericRange(tool, field.field) : null;
  function commit() {
    if (!range) { if (text.trim() !== String(value ?? "")) onSave(text.trim()); return; }
    const next = Math.min(range.max, Math.max(range.min, Math.round(Number(text) || range.min)));
    setText(String(next));
    if (next !== value) onSave(next);
  }
  const input = <ClusterInput type={range ? "number" : "text"} aria-label={field.label} min={range?.min} max={range?.max} value={text} disabled={disabled} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />;
  return field.kind === "number" ? <span className="in-unit">{input}<small>{field.unit}</small></span> : input;
}

function Chips({ label, options, chosen, disabled, onToggle }: { label: string; options: Array<[string, string]>; chosen: string[]; disabled: boolean; onToggle: (id: string) => void }) {
  return <div className="in-chips" role="group" aria-label={label}><b>{label}</b>{options.map(([id, name]) => <button key={id} type="button" aria-pressed={chosen.includes(id)} disabled={disabled} onClick={() => onToggle(id)}>{name}</button>)}</div>;
}

/** What counts as billable: a listed project, a listed kind of work, or everything else by default. */
function Billable({ config, projects, disabled, onSave }: { config: Record<string, any>; projects: Project[]; disabled: boolean; onSave: (field: string, value: unknown) => Promise<void> }) {
  const flip = (field: string, id: string) => { const list: string[] = config[field] || []; void onSave(field, list.includes(id) ? list.filter((item) => item !== id) : [...list, id]); };
  const open = projects.filter((project) => !project.archived);
  return <div className="in-billable">
    <ClusterSettingsRow label="Everything is billable" description={config.defaultBillable ? undefined : "Only what's picked below."}><ClusterToggle checked={Boolean(config.defaultBillable)} disabled={disabled} aria-label="Everything is billable" onCheckedChange={(on) => void onSave("defaultBillable", on)} /></ClusterSettingsRow>
    {config.defaultBillable ? null : <>
      {open.length ? <Chips label="Projects" options={open.map((project) => [project.id, project.name])} chosen={config.billableProjectIds || []} disabled={disabled} onToggle={(id) => flip("billableProjectIds", id)} /> : null}
      <Chips label="Kinds of work" options={TIME_KINDS.map((kind) => [kind, kind[0].toUpperCase() + kind.slice(1)])} chosen={config.billableCategories || []} disabled={disabled} onToggle={(id) => flip("billableCategories", id)} />
    </>}
  </div>;
}

type ProjectView = { value: string; source: "studio" | "project"; revision: number | null; lockUserOverride: boolean };
/** A project's calendar can open on something other than the studio's choice. */
function ProjectCalendarView({ projects }: { projects: Project[] }) {
  const [projectId, setProjectId] = useState("");
  const [current, setCurrent] = useState<ProjectView | null>(null);
  const [error, setError] = useState("");
  const path = `/api/admin/tools/calendar/projects/${encodeURIComponent(projectId)}/default-view`;
  useEffect(() => { setCurrent(null); setError(""); if (projectId) void api<ProjectView>(path).then(setCurrent).catch((why) => setError(apiErrorText(why))); }, [projectId]);
  async function set(value: string | null, lock = false) {
    try { setCurrent(await api<ProjectView>(path, { method: "PUT", body: JSON.stringify({ value, expectedRevision: current?.revision ?? null, lockUserOverride: value ? lock : false }) })); setError(""); }
    catch (why) { setError(apiErrorText(why)); }
  }
  return <div className="in-fields in-project">
    <label><span>A project that opens differently</span><ClusterNativeSelect value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">Choose a project</option>{projects.filter((project) => !project.archived).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</ClusterNativeSelect></label>
    {current ? <><label><span>Opens on</span><ClusterNativeSelect value={current.source === "project" ? current.value : ""} onChange={(event) => void set(event.target.value || null, current.lockUserOverride)}><option value="">Same as the studio</option>{VIEWS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</ClusterNativeSelect></label>
      {current.source === "project" ? <span className="in-check"><ClusterInput type="checkbox" aria-label="Even if someone prefers another view" checked={current.lockUserOverride} onChange={(event) => void set(current.value, event.target.checked)} /> Even if someone prefers another view</span> : null}</> : null}
    {error ? <p className="sp-error" role="alert">{error}</p> : null}
  </div>;
}

function People({ tool, users, onChanged }: { tool: ToolKey; users: UserActivitySummary[]; onChanged: () => Promise<void> }) {
  const [saving, setSaving] = useState(""), [error, setError] = useState("");
  const permission = tool as ToolPermissionKey;
  async function set(user: UserActivitySummary, level: ToolPermissionLevel) {
    setSaving(user.id); setError("");
    try { await api(`/api/users/${user.id}`, { method: "PATCH", body: JSON.stringify({ toolPermissions: { ...((user as any).toolPermissions || {}), [permission]: level } }) }); await onChanged(); }
    catch (why) { setError(apiErrorText(why)); } finally { setSaving(""); }
  }
  return <>
    {error ? <p className="sp-error" role="alert">{error}</p> : null}
    <div className="in-settings">{users.filter((user) => !user.archived).map((user) => <ClusterSettingsRow key={user.id} label={user.displayName || user.username} description={user.isAdmin ? "Admins can use everything." : undefined}>
      {user.isAdmin ? <span className="sp-note">Manage</span> : <ClusterNativeSelect aria-label={`${user.displayName || user.username}'s access`} value={getToolLevel(user as any, permission)} disabled={saving === user.id} onChange={(event) => void set(user, event.target.value as ToolPermissionLevel)}>{LEVELS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</ClusterNativeSelect>}
    </ClusterSettingsRow>)}</div>
  </>;
}

function Upkeep({ tool, label }: { tool: Tool; label: string }) {
  const [days, setDays] = useState<Record<string, number>>(() => Object.fromEntries(tool.operations.map((operation) => [operation.id, operation.defaultDays || 30])));
  const [results, setResults] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  async function run(operation: Operation) {
    const age = operation.requiresDays ? days[operation.id] : undefined;
    if (operation.danger && !await confirmCluster({ title: `${operation.label}?`, message: `${age ? `Anything in ${label} older than ${age} days. ` : ""}This can't be undone.`, confirmLabel: operation.label, tone: "danger" })) return;
    setBusy(operation.id);
    let text: ReactNode;
    try { text = (await api<{ message: string }>(`/api/admin/tools/${tool.key}/actions/${operation.id}`, { method: "POST", body: JSON.stringify({ confirm: true, days: age }) })).message; }
    catch (error) { text = apiErrorText(error); }
    setResults((now) => ({ ...now, [operation.id]: String(text) })); setBusy("");
  }
  return <div className="in-settings">{tool.operations.map((operation) => <ClusterSettingsRow key={operation.id} label={operation.label} description={results[operation.id]}>
    {operation.requiresDays ? <span className="in-unit"><small>older than</small><ClusterInput type="number" min={1} max={3650} aria-label="Days" value={days[operation.id]} onChange={(event) => setDays({ ...days, [operation.id]: Math.max(1, Number(event.target.value) || 1) })} /><small>days</small></span> : null}
    <ClusterButton type="button" size="compact" variant={operation.danger ? "danger" : "secondary"} disabled={Boolean(busy)} busy={busy === operation.id} onClick={() => void run(operation)}>Run</ClusterButton>
  </ClusterSettingsRow>)}</div>;
}
