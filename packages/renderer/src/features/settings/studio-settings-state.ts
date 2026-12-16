import type { Settings, StudioSettingsSection } from "../application/application-models";

export type StudioSettingsSectionDescriptor = {
  key: StudioSettingsSection;
  label: string;
  group: string;
};

/* The one list of Studio settings pages: order, grouping and labels. Navigation
   and search both read it, so a page has one name and one place. */
export const STUDIO_SETTINGS_GROUPS: readonly { id: string; label: string; sections: readonly StudioSettingsSection[] }[] = [
  { id: "studio", label: "Studio", sections: ["identity", "privacy", "kiosk", "studioSystems"] },
  { id: "people", label: "People & access", sections: ["departments", "roles", "onboarding", "offboarding"] },
  { id: "projects", label: "Projects", sections: ["defaults", "projectTypes", "customFields", "whiteboards"] },
  { id: "delivery", label: "Delivery", sections: ["builds", "versioning", "qa", "automations"] },
];

const STUDIO_ADMIN_ONLY_SECTIONS: readonly StudioSettingsSection[] = ["privacy", "kiosk", "studioSystems", "onboarding", "offboarding"];

const STUDIO_SETTINGS_LABELS: Record<StudioSettingsSection, string> = {
  identity: "Identity & branding",
  privacy: "Privacy & data",
  kiosk: "Desktop kiosk",
  studioSystems: "Forms & policies",
  departments: "Departments",
  roles: "Roles & permissions",
  onboarding: "Onboarding",
  offboarding: "Offboarding",
  defaults: "Project defaults",
  projectTypes: "Project types",
  customFields: "Custom fields",
  whiteboards: "Whiteboards",
  builds: "Builds & releases",
  versioning: "Versioning",
  qa: "QA gates",
  automations: "Automations",
};

export function studioSettingsSectionLabel(section: StudioSettingsSection) {
  return STUDIO_SETTINGS_LABELS[section] || section;
}

export function studioSettingsSections(isAdmin: boolean): StudioSettingsSectionDescriptor[] {
  return STUDIO_SETTINGS_GROUPS.flatMap((group) => group.sections
    .filter((key) => isAdmin || !STUDIO_ADMIN_ONLY_SECTIONS.includes(key))
    .map((key) => ({ key, label: studioSettingsSectionLabel(key), group: group.label })));
}

export const STUDIO_ACTION_RULES = [
  { key: "studioProjectCreateRolesCsv", label: "Create projects", detail: "Create new studio projects and select their initial structure." },
  { key: "studioBuildApprovalRolesCsv", label: "Approve builds", detail: "Approve release candidates and build sign-off decisions." },
  { key: "studioQaApprovalRolesCsv", label: "Approve QA", detail: "Close QA gates and approve validation passes." },
  { key: "studioAdminRolesCsv", label: "Studio administration", detail: "Manage protected studio configuration and administration policy." },
] as const;
