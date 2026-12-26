import { useState } from "react";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { ClusterSelect } from "../../components/ClusterSelect";
import { DASHBOARD_WIDGETS, parseHomeWidgetKeyCsv } from "../home-widgets/home-widget-model";
import type { DashboardWidgetKey, Settings, StudioDepartmentDefinition, StudioRoleDefinition } from "../application/application-models";
import "./settings-pages.css";

type Policy = "studioHomeRecommendedWidgetsCsv" | "studioHomeRequiredWidgetsCsv" | "studioHomeUnavailableWidgetsCsv";

/** Which widgets a new Home starts with. A role's own list comes first, then its department's, then everyone's. */
export function StudioHomeDefaults({ settings, roles, departments, onPolicy, onRole, onDepartment }: {
  settings: Settings; roles: StudioRoleDefinition[]; departments: StudioDepartmentDefinition[];
  onPolicy: (field: Policy, widget: DashboardWidgetKey, on: boolean) => void;
  onRole: (id: string, widget: DashboardWidgetKey, on: boolean) => void;
  onDepartment: (id: string, widget: DashboardWidgetKey, on: boolean) => void;
}) {
  const [scope, setScope] = useState("all");
  const [kind, id] = scope.split(":");
  const chosen = kind === "role" ? roles.find((role) => role.id === id) : kind === "department" ? departments.find((department) => department.id === id) : null;
  const starts = new Set(parseHomeWidgetKeyCsv(chosen ? chosen.homeRecommendedWidgetsCsv : settings.studioHomeRecommendedWidgetsCsv));
  const required = new Set(parseHomeWidgetKeyCsv(settings.studioHomeRequiredWidgetsCsv)), hidden = new Set(parseHomeWidgetKeyCsv(settings.studioHomeUnavailableWidgetsCsv));
  const set = (widget: DashboardWidgetKey, on: boolean) => kind === "role" ? onRole(id, widget, on) : kind === "department" ? onDepartment(id, widget, on) : onPolicy("studioHomeRecommendedWidgetsCsv", widget, on);
  const half = Math.ceil(DASHBOARD_WIDGETS.length / 2);
  return <section className="sp-card">
    <header><h2>Widgets</h2><ClusterSelect ariaLabel="For" value={scope} onChange={setScope} options={[{ value: "all", label: "Everyone" }, ...departments.map((department) => ({ value: `department:${department.id}`, label: `${department.label} department` })), ...roles.map((role) => ({ value: `role:${role.id}`, label: role.label }))]} /></header>
    <div className="sp-halves">{[DASHBOARD_WIDGETS.slice(0, half), DASHBOARD_WIDGETS.slice(half)].map((list) => <table className="sp-table" key={list[0].key}>
      <thead><tr><th>Widget</th><th>Starts with</th>{chosen ? null : <><th>Always on</th><th>Never</th></>}</tr></thead>
      <tbody>{list.map((widget) => <tr key={widget.key}>
        <td><b>{widget.label}</b><small>{widget.detail}</small></td>
        <td><ClusterInput type="checkbox" aria-label={`${widget.label} starts on Home`} checked={starts.has(widget.key)} disabled={hidden.has(widget.key)} onChange={(event) => set(widget.key, event.target.checked)} /></td>
        {chosen ? null : <>
          <td><ClusterInput type="checkbox" aria-label={`${widget.label} always on Home`} checked={required.has(widget.key)} onChange={(event) => onPolicy("studioHomeRequiredWidgetsCsv", widget.key, event.target.checked)} /></td>
          <td><ClusterInput type="checkbox" aria-label={`${widget.label} never on Home`} checked={hidden.has(widget.key)} onChange={(event) => onPolicy("studioHomeUnavailableWidgetsCsv", widget.key, event.target.checked)} /></td>
        </>}
      </tr>)}</tbody>
    </table>)}</div>
  </section>;
}
