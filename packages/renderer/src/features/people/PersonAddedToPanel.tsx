import { CLUSTER_PROJECT_ROLES, resolveClusterProjectRole } from "@cluster/shared";
import { useEffect, useMemo, useState } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSelect } from "../../components/ClusterSelect";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { api, queryApi } from "../../core/api";
import type { Project } from "../application/application-models";
import { LibraryFolderPicker } from "../library/LibraryMoveDialog";
import type { LibraryItem } from "../library/library-types";
import "./person-added-to.css";

type FolderGrant = { folderId: string; title: string; access: string; path: string[]; folderColor: string | null; folderIcon: string | null };
const FOLDER_ACCESS = [{ value: "view", label: "Can view" }, { value: "contribute", label: "Can add files" }, { value: "edit", label: "Can edit" }, { value: "manage", label: "Can manage" }];
const ROLE_OPTIONS = CLUSTER_PROJECT_ROLES.filter((role) => role.key !== "lead").map((role) => ({ value: role.key, label: role.label }));

/** What a person has been added to. Access comes from being added; nothing here removes access they get elsewhere. */
export function PersonAddedToPanel({ personId, personName, projects, canManage, onOpenProject, onProjectsChanged }: {
  personId: string; personName: string; projects: Project[]; canManage: boolean;
  onOpenProject: (projectId: string) => void; onProjectsChanged: () => void;
}) {
  const [grants, setGrants] = useState<FolderGrant[] | null>(null);
  const [folders, setFolders] = useState<LibraryItem[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const [projectChoice, setProjectChoice] = useState("");
  const [roleChoice, setRoleChoice] = useState("contributor");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  async function loadGrants() {
    try {
      const result = await api<{ grants: FolderGrant[] }>(`/api/library/people/${encodeURIComponent(personId)}/folder-grants`);
      setGrants(result.grants || []);
    } catch { setGrants([]); }
  }
  useEffect(() => { setGrants(null); setFeedback(null); void loadGrants(); }, [personId]);

  const memberOf = useMemo(() => projects.filter((project) => !project.archived && (project.memberships || []).some((entry) => entry.userId === personId && (entry.status || "active") === "active")), [projects, personId]);
  const addable = projects.filter((project) => !project.archived && !memberOf.includes(project));
  const say = (text: string, ok = true) => setFeedback({ text, ok });

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true); setFeedback(null);
    try { await action(); say(done); } catch (error) { say(error instanceof Error ? error.message : "That change didn't save.", false); }
    finally { setBusy(false); }
  }

  // Project crews are saved whole, so send the current crew with this person added, changed or removed.
  async function saveCrew(project: Project, change: (crew: Map<string, string>) => void) {
    const crew = new Map((project.memberships || []).filter((entry) => (entry.status || "active") === "active").map((entry) => [entry.userId, resolveClusterProjectRole(entry.roleKey || entry.roleLabel)?.key || "contributor"]));
    change(crew);
    await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: "PATCH", body: JSON.stringify({ memberIds: [...crew.keys()], memberRoles: Object.fromEntries(crew), expectedRevision: project.revision }) });
    onProjectsChanged();
  }

  async function openFolderPicker() {
    if (!folders) {
      try {
        const result = await queryApi<{ folders?: LibraryItem[] }>("/api/library/workspace?includeContext=1&limit=20", { tags: ["library"] });
        setFolders(result.folders || []);
      } catch (error) { say(error instanceof Error ? error.message : "Folders couldn't be loaded.", false); return; }
    }
    setPicking(true);
  }

  const already = new Map((grants || []).map((grant) => [grant.folderId, "Already added"]));
  return <section className="pp-card pat" aria-label={`What ${personName} is added to`}>
    <header><h3>Added to</h3><span>People get access by being added to projects and folders</span></header>

    <div className="pat__group">
      <div className="pat__group-head"><h4>Projects <small>{memberOf.length}</small></h4>
        {canManage && addable.length ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => { setAddingProject((open) => !open); setProjectChoice(addable[0]?.id || ""); }}><ClusterIcon name="plus" />Add to project</ClusterButton> : null}
      </div>
      {addingProject ? <div className="pat__add">
        <ClusterSelect ariaLabel="Project" value={projectChoice} onChange={setProjectChoice} options={addable.map((project) => ({ value: project.id, label: project.name }))} />
        <ClusterSelect ariaLabel="Project role" value={roleChoice} onChange={setRoleChoice} options={ROLE_OPTIONS} />
        <ClusterButton size="compact" variant="primary" disabled={busy || !projectChoice} onClick={() => {
          const project = addable.find((entry) => entry.id === projectChoice);
          if (project) void run(() => saveCrew(project, (crew) => crew.set(personId, roleChoice)), `Added to ${project.name}`).then(() => setAddingProject(false));
        }}>Add</ClusterButton>
      </div> : null}
      {memberOf.map((project) => {
        const membership = project.memberships!.find((entry) => entry.userId === personId)!;
        const role = resolveClusterProjectRole(membership.roleKey || membership.roleLabel);
        return <div key={project.id} className="pat__row">
          <span className="pat__icon"><ClusterIcon name="project" /></span>
          <button type="button" className="pat__name" onClick={() => onOpenProject(project.id)}>{project.name}</button>
          {canManage && !membership.isLead
            ? <ClusterSelect ariaLabel={`Role on ${project.name}`} value={role?.key || "contributor"} disabled={busy} onChange={(key) => void run(() => saveCrew(project, (crew) => crew.set(personId, key)), "Role updated")} options={ROLE_OPTIONS} />
            : <span className="pat__level">{membership.isLead ? "Project Lead" : role?.label || "Member"}</span>}
          {canManage && !membership.isLead
            ? <ClusterIconButton label={`Remove from ${project.name}`} disabled={busy} onClick={() => void (async () => {
              if (!await confirmCluster({ title: `Remove from ${project.name}?`, message: `${personName} loses the access this project gives them. Access from other projects, folders and their role stays.`, confirmLabel: "Remove" })) return;
              await run(() => saveCrew(project, (crew) => crew.delete(personId)), `Removed from ${project.name}`);
            })()}><ClusterIcon name="close" /></ClusterIconButton> : <span />}
        </div>;
      })}
      {!memberOf.length ? <p className="pat__empty">Not on any project yet.</p> : null}
    </div>

    <div className="pat__group">
      <div className="pat__group-head"><h4>Folders <small>{grants ? grants.length : ""}</small></h4>
        {canManage ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void openFolderPicker()}><ClusterIcon name="plus" />Add to folder</ClusterButton> : null}
      </div>
      {grants === null ? <p className="pat__empty">Loading…</p> : null}
      {(grants || []).map((grant) => <div key={grant.folderId} className="pat__row">
        <span className="pat__icon" style={{ color: grant.folderColor || undefined }}><ClusterIcon name="folder" /></span>
        <span className="pat__name is-static" title={[...grant.path, grant.title].join(" › ")}>{grant.title}{grant.path.length ? <small>{grant.path.join(" › ")}</small> : null}</span>
        {canManage
          ? <ClusterSelect ariaLabel={`Access to ${grant.title}`} value={grant.access} disabled={busy} onChange={(access) => void run(async () => { await api(`/api/library/${encodeURIComponent(grant.folderId)}/permissions/${encodeURIComponent(personId)}`, { method: "PUT", body: JSON.stringify({ access }) }); await loadGrants(); }, "Access updated")} options={FOLDER_ACCESS} />
          : <span className="pat__level">{FOLDER_ACCESS.find((option) => option.value === grant.access)?.label || grant.access}</span>}
        {canManage
          ? <ClusterIconButton label={`Remove from ${grant.title}`} disabled={busy} onClick={() => void run(async () => { await api(`/api/library/${encodeURIComponent(grant.folderId)}/permissions/${encodeURIComponent(personId)}`, { method: "DELETE" }); await loadGrants(); }, `Removed from ${grant.title}`)}><ClusterIcon name="close" /></ClusterIconButton> : <span />}
      </div>)}
      {grants && !grants.length ? <p className="pat__empty">Not added to any folders. Project folders follow project membership.</p> : null}
    </div>
    {feedback ? <p className={`pp-feedback${feedback.ok ? "" : " error"}`} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p> : null}

    {picking && folders ? <LibraryFolderPicker title={`Add ${personName} to a folder`} actionLabel="Add" folders={folders} disabledIds={already} onClose={() => setPicking(false)}
      onPick={(folderId) => {
        setPicking(false);
        if (!folderId) return;
        const folder = folders.find((entry) => entry.id === folderId);
        void run(async () => { await api(`/api/library/${encodeURIComponent(folderId)}/permissions/${encodeURIComponent(personId)}`, { method: "PUT", body: JSON.stringify({ access: "view" }) }); await loadGrants(); }, `Added to ${folder?.title || "folder"}`);
      }} /> : null}
  </section>;
}
