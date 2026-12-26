import type { Settings, StudioSettingsSection } from "../application/application-models";

/** Studio settings render in two places: the Studio page itself, and People. */
export type StudioSettingsScope = "studio" | "people";

export type StudioSettingsSectionDescriptor = {
  key: StudioSettingsSection;
  label: string;
  group: string;
};

/* The one list of Studio settings pages: order, grouping and labels. Navigation
   and search both read it, so a page has one name and one place. */
export const STUDIO_SETTINGS_GROUPS: readonly { id: string; label: string; sections: readonly StudioSettingsSection[] }[] = [
  { id: "studio", label: "Studio", sections: ["identity", "home", "policies", "privacy", "kiosk"] },
  { id: "projects", label: "Projects", sections: ["defaults", "projectTypes", "customFields"] },
  { id: "delivery", label: "Delivery", sections: ["versioning", "automations", "packages"] },
];

/* Everything about people lives in People, beside Users, not in Studio
   settings. These are the sections its tabs render. */
export const PEOPLE_SETTINGS_SECTIONS: readonly StudioSettingsSection[] = ["departments", "roles", "access", "lifecycle"];

export type PeopleLifecycleTab = "onboarding" | "offboarding";
export function peopleLifecycleTab(value: unknown): PeopleLifecycleTab {
  return value === "offboarding" ? "offboarding" : "onboarding";
}

export function isPeopleSettingsSection(value: unknown): value is StudioSettingsSection {
  return PEOPLE_SETTINGS_SECTIONS.includes(value as StudioSettingsSection);
}

/** Where an older Studio settings link for a people page now lives.
    Onboarding and Offboarding were two pages; they are now two tabs of one. */
export function legacyStudioPeopleTarget(section: unknown): { section: string; subsection: string | null } | null {
  if (section === "departments" || section === "roles") return { section, subsection: null };
  if (section === "onboarding" || section === "offboarding") return { section: "lifecycle", subsection: section };
  return null;
}

const STUDIO_ADMIN_ONLY_SECTIONS: readonly StudioSettingsSection[] = ["privacy", "kiosk", "policies", "packages", "access", "lifecycle"];

const STUDIO_SETTINGS_LABELS: Record<StudioSettingsSection, string> = {
  identity: "Identity & branding",
  privacy: "Privacy & data",
  kiosk: "Desktop kiosk",
  home: "Home page",
  policies: "Policies",
  packages: "Packages",
  access: "Temporary access",
  departments: "Departments",
  roles: "Roles & permissions",
  lifecycle: "Onboarding & offboarding",
  defaults: "Project defaults",
  projectTypes: "Project types",
  customFields: "Custom fields",
  versioning: "Versioning",
  automations: "Automations",
};

export function studioSettingsSectionLabel(section: StudioSettingsSection) {
  return STUDIO_SETTINGS_LABELS[section] || section;
}

export function studioSettingsSections(isAdmin: boolean, scope: StudioSettingsScope = "studio"): StudioSettingsSectionDescriptor[] {
  const groups = scope === "people" ? [{ label: "People", sections: PEOPLE_SETTINGS_SECTIONS }] : STUDIO_SETTINGS_GROUPS;
  return groups.flatMap((group) => group.sections
    .filter((key) => isAdmin || !STUDIO_ADMIN_ONLY_SECTIONS.includes(key))
    .map((key) => ({ key, label: studioSettingsSectionLabel(key), group: group.label })));
}

export const STUDIO_ACTION_RULES = [
  { key: "studioProjectCreateRolesCsv", label: "Create projects", detail: "Create new studio projects and select their initial structure." },
  { key: "studioBuildApprovalRolesCsv", label: "Approve builds", detail: "Approve release candidates and build sign-off decisions." },
  { key: "studioQaApprovalRolesCsv", label: "Approve QA", detail: "Close QA gates and approve validation passes." },
  { key: "studioAdminRolesCsv", label: "Studio administration", detail: "Manage protected studio configuration and administration policy." },
] as const;
