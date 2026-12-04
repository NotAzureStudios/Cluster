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

type FolderGrant = { folderId: string; title: string; access: string; path: string[]; folderColor: string | null; folderIcon: string | null; via: { kind: "team" | "department"; id: string; name: string } | null };
type TeamMember = { userId: string; teamRoleId: string | null; roleLabel: string | null; allocationPercent: number; primaryMembership: boolean };
type Team = { id: string; name: string; color: string | null; revision: number; archived: boolean; members: TeamMember[] };
type Department = { id: string; name: string; archived?: boolean };
const FOLDER_ACCESS = [{ value: "view", label: "Can view" }, { value: "contribute", label: "Can add files" }, { value: "edit", label: "Can edit" }, { value: "manage", label: "Can manage" }];
const ROLE_OPTIONS = CLUSTER_PROJECT_ROLES.filter((role) => role.key !== "lead").map((role) => ({ value: role.key, label: role.label }));

/** What a person has been added to. Access comes from being added; nothing here removes access they get elsewhere. */
export function PersonAddedToPanel({ personId, personName, department, profileRevision, projects, canManage, onOpenProject, onProjectsChanged, onPersonChanged }: {
  personId: string; personName: string; department: string | null; profileRevision: number | null; projects: Project[]; canManage: boolean;
  onOpenProject: (projectId: string) => void; onProjectsChanged: () => void; onPersonChanged: () => void;
}) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [teamChoice, setTeamChoice] = useState("");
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
  async function loadTeams() {
    try { setTeams((await api<Team[]>("/api/team/teams")).filter((team) => !team.archived)); } catch { setTeams([]); }
  }
  useEffect(() => { setGrants(null); setFeedback(null); void loadGrants(); void loadTeams(); }, [personId]);
  useEffect(() => { if (canManage) void api<Department[]>("/api/departments").then((rows) => setDepartments((rows || []).filter((row) => !row.archived))).catch(() => setDepartments([])); }, [canManage]);
  // Departments besides the primary one.
  const [extraDepartments, setExtraDepartments] = useState<Department[]>([]);
  const [departmentChoice, setDepartmentChoice] = useState("");
  async function loadExtraDepartments() {
    try { setExtraDepartments((await api<{ additional: Department[] }>(`/api/users/${encodeURIComponent(personId)}/departments`)).additional || []); } catch { setExtraDepartments([]); }
  }
  useEffect(() => { void loadExtraDepartments(); }, [personId, department]);
  async function saveExtraDepartments(ids: string[]) {
    await api(`/api/users/${encodeURIComponent(personId)}/departments`, { method: "PUT", body: JSON.stringify({ departmentIds: ids }) });
    await Promise.all([loadExtraDepartments(), loadGrants()]);
  }
  const otherDepartments = departments.filter((entry) => entry.name !== department && !extraDepartments.some((extra) => extra.id === entry.id));
  const onTeams = (teams || []).filter((team) => team.members.some((member) => member.userId === personId));
  const otherTeams = (teams || []).filter((team) => !onTeams.includes(team));
  // Team rosters are saved whole; send the current roster with this person added or removed.
  async function saveRoster(team: Team, members: TeamMember[]) {
    await api(`/api/team/teams/${encodeURIComponent(team.id)}/members`, { method: "PUT", body: JSON.stringify({ expectedRevision: team.revision, members: members.map(({ userId, teamRoleId, allocationPercent, primaryMembership }) => ({ userId, teamRoleId: teamRoleId || null, allocationPercent, primaryMembership })) }) });
    await Promise.all([loadTeams(), loadGrants()]);
  }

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

  const already = new Map((grants || []).filter((grant) => !grant.via).map((grant) => [grant.folderId, "Already added"]));
  return <section className="pp-card pat" aria-label={`What ${personName} is added to`}>
    <header><h3>Added to</h3><span>Access comes from the department, teams, projects and folders someone is in</span></header>

    <div className="pat__group">
      <div className="pat__group-head"><h4>Departments</h4>
        {canManage && otherDepartments.length ? <div className="pat__inline-add">
          <ClusterSelect ariaLabel="Department to add" value={departmentChoice || otherDepartments[0].id} onChange={setDepartmentChoice} options={otherDepartments.map((entry) => ({ value: entry.id, label: entry.name }))} />
          <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => {
            const choice = otherDepartments.find((entry) => entry.id === (departmentChoice || otherDepartments[0].id));
            if (choice) void run(() => saveExtraDepartments([...extraDepartments.map((entry) => entry.id), choice.id]), `Added to ${choice.name}`).then(() => setDepartmentChoice(""));
          }}><ClusterIcon name="plus" />Add department</ClusterButton>
        </div> : null}
      </div>
      <div className="pat__row is-wide">
        <span className="pat__icon"><ClusterIcon name="operations" /></span>
        {canManage && profileRevision
          ? <ClusterSelect ariaLabel="Department" value={department || ""} disabled={busy} onChange={(name) => void run(async () => { await api(`/api/users/${encodeURIComponent(personId)}`, { method: "PATCH", body: JSON.stringify({ expectedProfileRevision: profileRevision, department: name || null }) }); onPersonChanged(); await loadGrants(); }, name ? `Moved to ${name}` : "Department cleared")}
            options={[{ value: "", label: "No department" }, ...departments.map((entry) => ({ value: entry.name, label: entry.name }))]} />
          : <span className="pat__name is-static">{department || "No department"}</span>}
        <span className="pat__level">{department && extraDepartments.length ? "Primary" : ""}</span><span />
      </div>
      {extraDepartments.map((entry) => <div key={entry.id} className="pat__row">
        <span className="pat__icon"><ClusterIcon name="operations" /></span>
        <span className="pat__name is-static">{entry.name}</span>
        <span className="pat__level" />
        {canManage ? <ClusterIconButton label={`Remove from ${entry.name}`} disabled={busy} onClick={() => void run(() => saveExtraDepartments(extraDepartments.filter((extra) => extra.id !== entry.id).map((extra) => extra.id)), `Removed from ${entry.name}`)}><ClusterIcon name="close" /></ClusterIconButton> : <span />}
      </div>)}
    </div>

    <div className="pat__group">
      <div className="pat__group-head"><h4>Teams <small>{teams ? onTeams.length : ""}</small></h4>
        {canManage && otherTeams.length ? <div className="pat__inline-add">
          <ClusterSelect ariaLabel="Team to add" value={teamChoice || otherTeams[0].id} onChange={setTeamChoice} options={otherTeams.map((team) => ({ value: team.id, label: team.name }))} />
          <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => {
            const team = otherTeams.find((entry) => entry.id === (teamChoice || otherTeams[0].id));
            if (team) void run(() => saveRoster(team, [...team.members, { userId: personId, teamRoleId: null, roleLabel: null, allocationPercent: 100, primaryMembership: false }]), `Added to ${team.name}`).then(() => setTeamChoice(""));
          }}><ClusterIcon name="plus" />Add to team</ClusterButton>
        </div> : null}
      </div>
      {onTeams.map((team) => {
        const membership = team.members.find((member) => member.userId === personId)!;
        return <div key={team.id} className="pat__row">
          <span className="pat__icon" style={{ color: team.color || undefined }}><ClusterIcon name="users" /></span>
          <span className="pat__name is-static">{team.name}{membership.roleLabel ? <small>{membership.roleLabel}</small> : null}</span>
          <span className="pat__level">{membership.primaryMembership ? "Primary team" : ""}</span>
          {canManage ? <ClusterIconButton label={`Remove from ${team.name}`} disabled={busy} onClick={() => void run(() => saveRoster(team, team.members.filter((member) => member.userId !== personId)), `Removed from ${team.name}`)}><ClusterIcon name="close" /></ClusterIconButton> : <span />}
        </div>;
      })}
      {teams && !onTeams.length ? <p className="pat__empty">Not on any team.</p> : null}
    </div>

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
      {(grants || []).map((grant) => <div key={`${grant.folderId}:${grant.via?.id || "direct"}`} className="pat__row">
        <span className="pat__icon" style={{ color: grant.folderColor || undefined }}><ClusterIcon name="folder" /></span>
        <span className="pat__name is-static" title={[...grant.path, grant.title].join(" › ")}>{grant.title}{grant.path.length ? <small>{grant.path.join(" › ")}</small> : null}</span>
        {grant.via ? <span className="pat__level">{FOLDER_ACCESS.find((option) => option.value === grant.access)?.label} · via {grant.via.name}</span> : canManage
          ? <ClusterSelect ariaLabel={`Access to ${grant.title}`} value={grant.access} disabled={busy} onChange={(access) => void run(async () => { await api(`/api/library/${encodeURIComponent(grant.folderId)}/permissions/user/${encodeURIComponent(personId)}`, { method: "PUT", body: JSON.stringify({ access }) }); await loadGrants(); }, "Access updated")} options={FOLDER_ACCESS} />
          : <span className="pat__level">{FOLDER_ACCESS.find((option) => option.value === grant.access)?.label || grant.access}</span>}
        {canManage && !grant.via
          ? <ClusterIconButton label={`Remove from ${grant.title}`} disabled={busy} onClick={() => void run(async () => { await api(`/api/library/${encodeURIComponent(grant.folderId)}/permissions/user/${encodeURIComponent(personId)}`, { method: "DELETE" }); await loadGrants(); }, `Removed from ${grant.title}`)}><ClusterIcon name="close" /></ClusterIconButton> : <span />}
      </div>)}
      {grants && !grants.length ? <p className="pat__empty">Not added to any folders. Project folders follow project membership.</p> : null}
    </div>
    {feedback ? <p className={`pp-feedback${feedback.ok ? "" : " error"}`} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p> : null}

    {picking && folders ? <LibraryFolderPicker title={`Add ${personName} to a folder`} actionLabel="Add" folders={folders} disabledIds={already} onClose={() => setPicking(false)}
      onPick={(folderId) => {
        setPicking(false);
        if (!folderId) return;
        const folder = folders.find((entry) => entry.id === folderId);
        void run(async () => { await api(`/api/library/${encodeURIComponent(folderId)}/permissions/user/${encodeURIComponent(personId)}`, { method: "PUT", body: JSON.stringify({ access: "view" }) }); await loadGrants(); }, `Added to ${folder?.title || "folder"}`);
      }} /> : null}
  </section>;
}
