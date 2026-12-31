import { useMemo, useState } from "react";
import { PROJECT_DATA_FIELDS, type ClusterDataExportDelivery, type ClusterDataExportFormat } from "@cluster/shared";
import { apiErrorPresentation } from "../../core/api";
import { requestClusterDataExport } from "../../core/data-export-client";
import { calendarDay } from "../../core/date-time";
import { ClusterDataTable, type ClusterDataTableColumn } from "../../components/ClusterDataTable";
import { DataExportBuilder } from "../../components/DataExportBuilder";
import { DataExportOperationFeedback } from "../../components/DataExportOperationFeedback";
import { DataImportBuilder } from "../../components/DataImportBuilder";
import type { CardActions } from "./ProjectCard";
import { closedLabel, isClosed, stepLabel, type BoardProject } from "./projects-board";

const day = (value: string | null) => value ? calendarDay(value).toLocaleDateString() : "";
/** Every project as rows, with import and export. */
export function ProjectsTable({ projects, actions, isAdmin, search }: { projects: BoardProject[]; actions: CardActions; isAdmin: boolean; search: string }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [jobId, setJobId] = useState("");
  const columns = useMemo<ClusterDataTableColumn<BoardProject>[]>(() => [
    { id: "name", header: "Project", hideable: false, pinnable: true, defaultWidth: 260, sortValue: (project) => project.name, cell: (project) => project.name },
    { id: "type", header: "Type", defaultWidth: 140, sortValue: (project) => project.typeLabel, cell: (project) => project.typeLabel },
    { id: "status", header: "Status", defaultWidth: 110, sortValue: (project) => project.status, cell: (project) => isClosed(project) ? closedLabel(project) : project.status === "on_hold" ? "On hold" : "Active" },
    { id: "step", header: "Step", defaultWidth: 140, sortValue: (project) => project.steps.filter((step) => step.doneAt).length / Math.max(1, project.steps.length), cell: stepLabel },
    { id: "series", header: "Series", defaultWidth: 140, sortValue: (project) => project.series?.name || "", cell: (project) => project.series?.name || "" },
    { id: "department", header: "Department", defaultWidth: 140, sortValue: (project) => project.department?.name || "", cell: (project) => project.department?.name || "" },
    { id: "lead", header: "Lead", defaultWidth: 130, sortValue: (project) => actions.nameOf(project.leadId || ""), cell: (project) => actions.nameOf(project.leadId || "") },
    { id: "people", header: "People", defaultWidth: 90, sortValue: (project) => project.crewIds.length, cell: (project) => project.crewIds.length },
    { id: "start", header: "Started", defaultWidth: 120, sortValue: (project) => project.startDate ? new Date(project.startDate) : null, cell: (project) => day(project.startDate) },
    { id: "due", header: "Due", defaultWidth: 120, sortValue: (project) => project.targetDate ? new Date(project.targetDate) : null, cell: (project) => day(project.targetDate) },
    { id: "updated", header: "Updated", defaultWidth: 120, sortValue: (project) => new Date(project.updatedAt), cell: (project) => new Date(project.updatedAt).toLocaleDateString() },
  ], [actions]);
  async function exportProjects(value: { format: ClusterDataExportFormat; fieldIds: string[]; scope: "view" | "selection"; delivery: ClusterDataExportDelivery }) {
    setBusy(true); setNote("");
    try {
      const result = await requestClusterDataExport({ resourceKind: "project", ...value, query: value.scope === "view" && search ? { search } : {}, selectedIds: value.scope === "selection" ? [...selected] : undefined, fileName: `projects-${new Date().toISOString().slice(0, 10)}` });
      if (result.mode === "background") setJobId(result.jobId); else setNote(`${result.rowCount} exported${result.truncated ? ", the most one file holds" : ""}`);
    } catch (reason) { setNote(apiErrorPresentation(reason).message); }
    setBusy(false);
  }
  return <div className="prj-table">
    <ClusterDataTable rows={projects} columns={columns} rowKey={(project) => project.id} rowLabel={(project) => project.name} label="Projects" selectedKeys={selected} onSelectionChange={(keys) => setSelected(new Set(keys))}
      onRowActivate={(project) => actions.open(project.id)} configurableColumns persistKey="projects-table" virtualization={{ rowHeight: 44, maxHeight: 760, minimumRows: 160, overscan: 12 }}
      tools={<>{isAdmin ? <DataImportBuilder resourceKind="project" label="Projects" /> : null}<DataExportBuilder fields={PROJECT_DATA_FIELDS} selectionCount={selected.size} busy={busy} onExport={exportProjects} />{note ? <small aria-live="polite">{note}</small> : null}</>} />
    <DataExportOperationFeedback jobId={jobId} onDismiss={() => setJobId("")} />
  </div>;
}
