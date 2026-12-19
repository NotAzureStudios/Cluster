import { useCallback, useEffect, useMemo, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { PersonPicture } from "../../components/PersonAvatar";
import { displayUserName } from "../people/people-utils";
import type { Project, User } from "../application/application-models";
import { ProjectSectionHeader, ProjectSectionStatus } from "./ProjectWorkspacePrimitives";
import "./project-settings.css";
import "./project-crew.css";

/* A project's crew: teams from the studio's presets, their roles, and who holds them.
   A person can hold several roles; their access is the highest of them. */

type CrewRole = { id: string; key: string | null; name: string; accessLevel: string; userIds?: string[] };
type CrewTeam = { id: string; key: string | null; name: string; color: string | null; roles: CrewRole[]; suggested?: boolean };
type Crew = { canManage: boolean; leadUserId: string | null; memberIds: string[]; teams: CrewTeam[]; presets: CrewTeam[] };
type Draft = { leadUserId: string; memberIds: string[]; teamIds: string[]; assignments: Array<{ userId: string; roleId: string }> };

const draftOf = (crew: Crew): Draft => ({
  leadUserId: crew.leadUserId || "",
  memberIds: crew.memberIds,
  teamIds: crew.teams.map((team) => team.id),
  assignments: crew.teams.flatMap((team) => team.roles.flatMap((role) => (role.userIds || []).map((userId) => ({ userId, roleId: role.id })))),
});
const same = (a: Draft, b: Draft) => JSON.stringify({ ...a, memberIds: [...a.memberIds].sort(), assignments: [...a.assignments].map((x) => `${x.roleId}:${x.userId}`).sort() })
  === JSON.stringify({ ...b, memberIds: [...b.memberIds].sort(), assignments: [...b.assignments].map((x) => `${x.roleId}:${x.userId}`).sort() });

export function ProjectTeamPanel({ project, users, onSaved }: { project: Project; users: User[]; onSaved?: () => void }) {
  const [crew, setCrew] = useState<Crew | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const load = useCallback(() => api<Crew>(`/api/projects/${project.id}/crew`).then((result) => { setCrew(result); setDraft(draftOf(result)); }).catch((cause) => setStatus(apiErrorPresentation(cause).message)), [project.id]);
  useEffect(() => { void load(); }, [load, project.revision]);

  const people = useMemo(() => new Map(users.filter((user) => !user.archived).map((user) => [user.id, user])), [users]);
  const presets = useMemo(() => new Map((crew?.presets || []).map((team) => [team.id, team])), [crew]);
  if (!crew || !draft) return <section className="project-subpage-v312"><ProjectSectionStatus tone="danger">{status}</ProjectSectionStatus></section>;

  const canManage = crew.canManage;
  const dirty = !same(draft, draftOf(crew));
  const holders = (roleId: string) => draft.assignments.filter((row) => row.roleId === roleId).map((row) => row.userId);
  const withRole = new Set(draft.assignments.map((row) => row.userId));
  const unassigned = draft.memberIds.filter((id) => !withRole.has(id) && id !== draft.leadUserId);
  const teams = draft.teamIds.map((id) => presets.get(id)).filter((team): team is CrewTeam => Boolean(team));
  const addable = [...presets.values()].filter((team) => !draft.teamIds.includes(team.id));
  const memberCount = new Set([draft.leadUserId, ...draft.memberIds, ...withRole]).size;

  const change = (next: Partial<Draft>) => setDraft({ ...draft, ...next });
  const assign = (roleId: string, userId: string) => userId && change({ assignments: [...draft.assignments, { roleId, userId }] });
  const unassign = (roleId: string, userId: string) => change({ assignments: draft.assignments.filter((row) => !(row.roleId === roleId && row.userId === userId)) });
  const removeTeam = (team: CrewTeam) => change({ teamIds: draft.teamIds.filter((id) => id !== team.id), assignments: draft.assignments.filter((row) => !team.roles.some((role) => role.id === row.roleId)) });

  async function save() {
    if (!draft) return;
    setBusy(true); setStatus("");
    try {
      const result = await api<Crew>(`/api/projects/${project.id}/crew`, { method: "PUT", body: JSON.stringify({ ...draft, memberIds: draft.memberIds.filter((id) => people.has(id)) }) });
      setCrew(result); setDraft(draftOf(result)); setStatus("Saved"); onSaved?.();
    } catch (cause) { setStatus(apiErrorPresentation(cause).message); }
    finally { setBusy(false); }
  }

  const personChip = (userId: string, onRemove?: () => void) => {
    const person = people.get(userId);
    const name = person ? displayUserName(person) : "Former member";
    return <span className="crew-person" key={userId}>
      <i><PersonPicture userId={userId} name={name} imageUrl={person?.avatarUrl} /></i>{name}
      {onRemove && canManage ? <button type="button" aria-label={`Remove ${name}`} onClick={onRemove}><ClusterIcon name="close" /></button> : null}
    </span>;
  };
  const picker = (label: string, exclude: string[], onPick: (userId: string) => void) => canManage
    ? <span className="crew-add"><ClusterIcon name="plus" />
        <select aria-label={label} title={label} value="" onChange={(event) => onPick(event.target.value)}>
          <option value="" disabled>{label}</option>
          {[...people.values()].filter((user) => !exclude.includes(user.id)).map((user) => <option key={user.id} value={user.id}>{displayUserName(user)}</option>)}
        </select>
      </span>
    : null;

  return <section className="project-subpage-v312 crew">
    <ProjectSectionHeader eyebrow="People" title="Project crew"
      metrics={[{ label: "People", value: memberCount, tone: memberCount ? "accent" : "warning" }, { label: "Teams", value: teams.length }, { label: "Roles filled", value: new Set(draft.assignments.map((row) => row.roleId)).size }]}
      actions={canManage ? <ClusterButton variant="primary" disabled={busy || !dirty || !draft.leadUserId} onClick={() => void save()}>{dirty ? "Save crew" : "Saved"}</ClusterButton> : undefined} />
    {status && status !== "Saved" ? <ProjectSectionStatus tone="danger">{status}</ProjectSectionStatus> : null}

    <div className="crew-lead">
      <span>Project Lead</span>
      {canManage ? <ClusterNativeSelect aria-label="Project Lead" value={draft.leadUserId} onChange={(event) => change({ leadUserId: event.target.value })}>
        {!draft.leadUserId ? <option value="">Choose…</option> : null}
        {[...people.values()].map((user) => <option key={user.id} value={user.id}>{displayUserName(user)}</option>)}
      </ClusterNativeSelect> : draft.leadUserId ? personChip(draft.leadUserId) : null}
    </div>

    <div className="crew-teams">
      {teams.map((team) => <article className="crew-team" key={team.id} style={{ "--team-color": team.color || "var(--accent)" } as React.CSSProperties}>
        <header><strong>{team.name}</strong>{canManage ? <ClusterIconButton label={`Remove ${team.name}`} onClick={() => removeTeam(team)}><ClusterIcon name="close" /></ClusterIconButton> : null}</header>
        {team.roles.map((role) => <div className="crew-role" key={role.id}>
          <span title={`${role.name} · ${role.accessLevel}`}>{role.name}{role.accessLevel !== "contribute" ? <em>{role.accessLevel === "manage" ? "Manages" : "Views"}</em> : null}</span>
          <div>{holders(role.id).map((userId) => personChip(userId, () => unassign(role.id, userId)))}{picker(`Add to ${role.name}`, holders(role.id), (userId) => assign(role.id, userId))}</div>
        </div>)}
      </article>)}
    </div>

    {canManage && addable.length ? <div className="crew-presets">
      {addable.filter((team) => team.suggested).map((team) => <ClusterButton key={team.id} size="compact" variant="secondary" onClick={() => change({ teamIds: [...draft.teamIds, team.id] })}><ClusterIcon name="plus" /> {team.name}</ClusterButton>)}
      {addable.some((team) => !team.suggested) ? <ClusterNativeSelect aria-label="Add a team" value="" onChange={(event) => event.target.value && change({ teamIds: [...draft.teamIds, event.target.value] })}>
        <option value="">Add a team…</option>
        {addable.filter((team) => !team.suggested).map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
      </ClusterNativeSelect> : null}
    </div> : null}

    <div className="crew-role crew-unassigned">
      <span>No role</span>
      <div>{unassigned.map((userId) => personChip(userId, () => change({ memberIds: draft.memberIds.filter((id) => id !== userId) })))}{picker("Add someone without a role", [...draft.memberIds, draft.leadUserId], (userId) => userId && change({ memberIds: [...draft.memberIds, userId] }))}</div>
    </div>
  </section>;
}
