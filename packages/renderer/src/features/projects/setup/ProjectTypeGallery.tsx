import { CLUSTER_PROJECT_MODULES, type ClusterProjectTypeDefinition } from "@cluster/shared";
import { LibraryIcon } from "../../../components/LibraryIcon";
import { ResourceIdentityMark } from "../../../components/ResourceIdentityMark";
import "./type-gallery.css";

/** Every type a project can start as, with what it comes with. */
export function ProjectTypeGallery({ types, value, onChange }: { types: ClusterProjectTypeDefinition[]; value: string; onChange: (id: string) => void }) {
  return <div className="tg" role="radiogroup" aria-label="Project type">{types.map((type) => <button key={type.id} type="button" role="radio" aria-checked={type.id === value} onClick={() => onChange(type.id)}>
    <ResourceIdentityMark iconId={type.iconId} projectType={type.category} label={type.label} />
    <span><b>{type.label}</b>{type.note ? <small>{type.note}</small> : null}</span>
    <i aria-label={`Includes ${CLUSTER_PROJECT_MODULES.filter((module) => type.modules.includes(module.id)).map((module) => module.label).join(", ")}`}>{CLUSTER_PROJECT_MODULES.filter((module) => type.modules.includes(module.id)).map((module) => <em key={module.id} title={module.label}><LibraryIcon set="tabler" name={module.icon} /></em>)}</i>
  </button>)}</div>;
}
