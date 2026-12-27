import { useMemo, type ReactNode } from "react";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { SettingsShellHostContext } from "../../components/SettingsWorkspaceShell";
import "./people-frame.css";

type Page = { section: string | null; label: string; icon: ClusterIconName; needs: "people" | "contacts" | "admin" };
const CONTACTS = "contacts";
const PAGES: Page[] = [
  { section: null, label: "Directory", icon: "users", needs: "people" },
  { section: CONTACTS, label: "Contacts", icon: "book", needs: "contacts" },
  { section: "admin", label: "Users", icon: "user", needs: "admin" },
  { section: "departments", label: "Departments", icon: "operations", needs: "admin" },
  { section: "roles", label: "Roles & permissions", icon: "lock", needs: "admin" },
  { section: "access", label: "Temporary access", icon: "clock", needs: "admin" },
  { section: "lifecycle", label: "Onboarding & offboarding", icon: "check", needs: "admin" },
];

export type PeopleAccess = { people: boolean; contacts: boolean; admin: boolean };

/** People: the directory, contacts, and for admins everything about managing accounts, one tab each. Someone with only one of them sees no tabs. */
export function PeopleFrame({ section, access, onNavigate, onOpenContacts, children }: { section?: string | null; access: PeopleAccess; onNavigate: (section: string | null) => void; onOpenContacts: () => void; children: ReactNode }) {
  const pages = PAGES.filter((page) => access[page.needs]);
  // The pages inside have no navigation of their own to show.
  const host = useMemo(() => ({ publish: () => undefined }), []);
  // One person's account opens from Users.
  const current = section === "account" ? "admin" : pages.some((page) => page.section === section) ? section : null;
  if (pages.length < 2) return <>{children}</>;
  return <div className="ppf">
    <nav className="ppf-tabs" aria-label="People">{pages.map((page) => <button key={page.label} type="button" aria-current={page.section === current ? "page" : undefined} ref={(node) => { if (node?.hasAttribute("aria-current")) node.scrollIntoView({ block: "nearest", inline: "center" }); }} onClick={() => page.section === CONTACTS ? onOpenContacts() : onNavigate(page.section)}>
      <ClusterIcon name={page.icon} aria-hidden="true" /><span>{page.label}</span>
    </button>)}</nav>
    <div className="ppf-main"><SettingsShellHostContext.Provider value={host}>{children}</SettingsShellHostContext.Provider></div>
  </div>;
}
