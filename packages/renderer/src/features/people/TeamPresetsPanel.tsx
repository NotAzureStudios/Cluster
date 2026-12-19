import { useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import "../projects/project-crew.css";

/* The studio's teams and their roles: what projects pick from for their crew. A role's
   access is what holding it on a project allows; access adds up across roles. */

type Role = { id: string; name: string; accessLevel: string };
type Team = { id: string; name: string; color: string | null; projectId: string | null; roles: Role[]; members: unknown[] };
const ACCESS = [{ value: "view", label: "Views" }, { value: "contribute", label: "Contributes" }, { value: "manage", label: "Manages" }];

export function TeamPresetsPanel({ canManage }: { canManage: boolean }) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const load = useCallback(() => api<Team[]>("/api/team/teams").then((all) => setTeams(all.filter((team) => !team.projectId))).catch((cause) => setError(apiErrorPresentation(cause).message)), []);
  useEffect(() => { void load(); }, [load]);

  async function run(work: Promise<unknown>) {
    setError("");
    try { await work; await load(); } catch (cause) { setError(apiErrorPresentation(cause).message); }
  }
  const addRole = (team: Team) => {
    const name = (drafts[team.id] || "").trim();
    if (!name) return;
    setDrafts((current) => ({ ...current, [team.id]: "" }));
    void run(api(`/api/team/teams/${team.id}/roles`, { method: "POST", body: JSON.stringify({ name }) }));
  };

  if (!teams) return error ? <p className="yt__bad" role="alert">{error}</p> : null;
  if (!teams.length) return <ClusterEmptyState compact kind="empty" icon="users" title="No teams yet" description="Projects pick their crew from these teams." />;
  return <div className="crew">
    {error ? <p className="crew-error" role="alert">{error}</p> : null}
    <div className="crew-teams">
      {teams.map((team) => <article className="crew-team" key={team.id} style={{ "--team-color": team.color || "var(--accent)" } as React.CSSProperties}>
        <header><strong>{team.name}</strong>{team.members.length ? <small>{team.members.length} standing members</small> : null}</header>
        {team.roles.map((role) => <div className="crew-role" key={role.id}>
          <span>{role.name}</span>
          <div>{canManage
            ? <><ClusterNativeSelect aria-label={`${role.name} access`} value={role.accessLevel} onChange={(event) => void run(api(`/api/team/roles/${role.id}`, { method: "PATCH", body: JSON.stringify({ accessLevel: event.target.value }) }))}>
                {ACCESS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </ClusterNativeSelect>
              <ClusterIconButton label={`Remove ${role.name}`} onClick={() => void run(api(`/api/team/roles/${role.id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) }))}><ClusterIcon name="close" /></ClusterIconButton></>
            : <small>{ACCESS.find((option) => option.value === role.accessLevel)?.label}</small>}</div>
        </div>)}
        {canManage ? <form className="crew-role" onSubmit={(event) => { event.preventDefault(); addRole(team); }}>
          <ClusterTextInput aria-label={`New role in ${team.name}`} placeholder="New role" value={drafts[team.id] || ""} onChange={(event) => setDrafts((current) => ({ ...current, [team.id]: event.target.value }))} />
          <div><ClusterButton size="compact" variant="secondary" type="submit" disabled={!(drafts[team.id] || "").trim()}>Add role</ClusterButton></div>
        </form> : null}
      </article>)}
    </div>
  </div>;
}
