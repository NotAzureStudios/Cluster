import { useEffect, useState } from "react";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { StudioOnboardingPanel } from "./StudioOnboardingPanel";
import { StudioOffboardingPanel } from "./StudioOffboardingPanel";
import { peopleLifecycleTab, type PeopleLifecycleTab } from "./studio-settings-state";

/* Onboarding and Offboarding: how someone joins the studio and how they
   leave it, on one page in Admin beside Users. Each tab keeps its own panel. */
const TABS: readonly { value: PeopleLifecycleTab; label: string }[] = [
  { value: "onboarding", label: "Onboarding" },
  { value: "offboarding", label: "Offboarding" },
];

export function PeopleLifecyclePanel({ tab, onTabChange }: { tab?: string | null; onTabChange?: (tab: string) => void }) {
  const [active, setActive] = useState<PeopleLifecycleTab>(() => peopleLifecycleTab(tab));
  useEffect(() => { setActive(peopleLifecycleTab(tab)); }, [tab]);
  const choose = (next: PeopleLifecycleTab) => {
    setActive(next);
    onTabChange?.(next);
  };
  return <div className="people-lifecycle">
    <ClusterSegmentedControl value={active} onChange={choose} label="Onboarding or offboarding" options={TABS} />
    {active === "onboarding" ? <StudioOnboardingPanel /> : <StudioOffboardingPanel />}
  </div>;
}
