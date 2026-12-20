import { ToolPageHeader } from "../../components/ToolPageHeader";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { PersonnelRecordsPanel } from "../people/PersonnelRecordsPanel";
import { MyFormsPanel } from "../settings/MyFormsPanel";
import "./my-records.css";

type Section = "records" | "forms";

/** Library → My records: everything the studio keeps about you, in one place. */
export function MyRecordsPage({ section, onSectionChange }: { section?: string | null; onSectionChange?: (section: string) => void }) {
  const active: Section = section === "forms" ? "forms" : "records";
  return <main className="mrec" aria-label="My records">
    <ToolPageHeader title="My records" icon="records" actions={
      <ClusterSegmentedControl label="My records view" value={active} onChange={(next) => onSectionChange?.(next)}
        options={[{ value: "records", label: "Records" }, { value: "forms", label: "Forms" }]} />
    } />
    <section className="mrec__body" aria-label={active === "forms" ? "Forms" : "Records"}>
      {active === "forms" ? <MyFormsPanel /> : <PersonnelRecordsPanel />}
    </section>
  </main>;
}
