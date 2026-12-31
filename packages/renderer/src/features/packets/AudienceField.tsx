import { useEffect, useMemo, useRef, useState } from "react";
import { queryApi } from "../../core/api";
import { ClusterFloatingSurface } from "../../components/ClusterFloatingSurface";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { PersonPicture } from "../../components/PersonAvatar";

export type AudienceTarget = { kind: string; id?: string };
type Option = { id: string; label: string; detail?: string; external?: boolean };
type Catalog = { departments: Option[]; teams: Option[]; roles: Option[]; projects: Option[]; users: Option[] };
type Row = Option & { kind: string };
const KIND: Record<string, { label: string; icon: ClusterIconName; key: keyof Catalog }> = {
  department: { label: "Department", icon: "folder", key: "departments" }, team: { label: "Team", icon: "users", key: "teams" }, role: { label: "Role", icon: "records", key: "roles" },
  project: { label: "Project", icon: "project", key: "projects" }, user: { label: "Person", icon: "user", key: "users" },
};

/** Who something is for: chips, and one search across teams, roles, projects and people. */
export function AudienceField({ label, kinds, outside = false, value, onChange }: { label: string; kinds: string[]; outside?: boolean; value: AudienceTarget[]; onChange: (next: AudienceTarget[]) => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null), [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const anchor = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { void queryApi<Catalog>("/api/studio-audience/options", { staleMs: 30_000, maxAgeMs: 5 * 60_000, tags: ["people", "studio-audience"] }).then(setCatalog).catch(() => setCatalog({ departments: [], teams: [], roles: [], projects: [], users: [] })); }, []);
  const rows = useMemo<Row[]>(() => catalog ? kinds.flatMap((kind) => catalog[KIND[kind]!.key].filter((row) => kind !== "user" || Boolean(row.external) === outside).map((row) => ({ ...row, kind }))) : [], [catalog, kinds.join(), outside]);
  const has = (row: { kind: string; id?: string }) => value.some((target) => target.kind === row.kind && target.id === row.id);
  const needle = query.trim().toLowerCase(), shown = rows.filter((row) => !has(row) && (!needle || row.label.toLowerCase().includes(needle) || KIND[row.kind]!.label.toLowerCase().includes(needle))).slice(0, 60);
  const icon = (row: { kind: string; id?: string; label: string }) => row.kind === "user" ? <i className="pkt-who__face"><PersonPicture userId={row.id} name={row.label} /></i> : <ClusterIcon name={KIND[row.kind]?.icon || "users"} />;
  return <div className="pkt-who">
    {value.map((target) => { const row = rows.find((entry) => entry.kind === target.kind && entry.id === target.id), name = row?.label || (catalog ? "Removed" : "…"); return <span key={`${target.kind}:${target.id}`} className="pkt-who__chip">{icon({ kind: target.kind, id: target.id, label: name })}{name}<button type="button" aria-label={`Remove ${name}`} onClick={() => onChange(value.filter((entry) => entry !== target))}><ClusterIcon name="close" /></button></span>; })}
    <button ref={anchor} type="button" className="pkt-who__add" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}><ClusterIcon name="plus" />{value.length ? "" : "Add"}</button>
    <ClusterFloatingSurface open={open} anchorRef={anchor} label={label} placement="bottom-start" mobileMode="sheet" autoFocus="first" autoFocusSelector="input" className="pkt-who__menu" onDismiss={() => { setOpen(false); setQuery(""); }}>
      <ClusterInput type="search" aria-label={label} placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && shown[0]) { event.preventDefault(); onChange([...value, { kind: shown[0].kind, id: shown[0].id }]); setQuery(""); } }} />
      <ul>{shown.map((row) => <li key={`${row.kind}:${row.id}`}><button type="button" onClick={() => onChange([...value, { kind: row.kind, id: row.id }])}>{icon(row)}<span>{row.label}</span><small>{row.kind === "user" ? "" : KIND[row.kind]!.label}</small></button></li>)}{shown.length ? null : <li><p>{catalog ? "Nobody matches" : ""}</p></li>}</ul>
    </ClusterFloatingSurface>
  </div>;
}
