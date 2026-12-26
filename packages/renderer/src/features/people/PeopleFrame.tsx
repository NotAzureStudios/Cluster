import { useMemo, type ReactNode } from "react";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { SettingsShellHostContext } from "../../components/SettingsWorkspaceShell";
import "./people-frame.css";

const PAGES: Array<{ section: string | null; label: string; icon: ClusterIconName }> = [
  { section: null, label: "Directory", icon: "book" },
  { section: "admin", label: "Users", icon: "user" },
  { section: "departments", label: "Departments", icon: "users" },
  { section: "roles", label: "Roles & permissions", icon: "lock" },
  { section: "access", label: "Temporary access", icon: "clock" },
  { section: "lifecycle", label: "Onboarding & offboarding", icon: "check" },
];

/** People, for admins: everyone in the studio and everything about managing them, one tab each. */
export function PeopleFrame({ section, onNavigate, children }: { section?: string | null; onNavigate: (section: string | null) => void; children: ReactNode }) {
  // The pages inside have no navigation of their own to show.
  const host = useMemo(() => ({ publish: () => undefined }), []);
  // One person's account opens from Users.
  const current = section === "account" ? "admin" : PAGES.some((page) => page.section === section) ? section : null;
  return <div className="ppf">
    <nav className="ppf-tabs" aria-label="People">{PAGES.map((page) => <button key={page.label} type="button" aria-current={page.section === current ? "page" : undefined} ref={(node) => { if (node?.hasAttribute("aria-current")) node.scrollIntoView({ block: "nearest", inline: "center" }); }} onClick={() => onNavigate(page.section)}>
      <ClusterIcon name={page.icon} aria-hidden="true" /><span>{page.label}</span>
    </button>)}</nav>
    <div className="ppf-main"><SettingsShellHostContext.Provider value={host}>{children}</SettingsShellHostContext.Provider></div>
  </div>;
}
