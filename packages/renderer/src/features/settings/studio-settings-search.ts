import type { StudioSettingsSection } from "../application/application-models";
import type { ClusterSettingsSearchEntry } from "../../components/cluster-settings-search";
import type { StudioSettingsSectionDescriptor } from "./studio-settings-state";

const STUDIO_SETTING_TERMS: Partial<Record<StudioSettingsSection, string>> = {
  identity: "brand logo organization studio name workspace timezone prefix logo appearance",
  privacy: "privacy data retention notice consent",
  kiosk: "devices kiosk profiles idle touchscreen screen lock",
  policies: "policies rules code of conduct acceptance signature required agreement",
  packages: "packages signed distribution rollout desktop",
  access: "access renewals expiry extend scoped grants temporary project",
  home: "home page dashboard widgets default required hidden role department",
  lifecycle: "onboarding new hire joining plan checklist steps reminders welcome offboarding leaving exit departure handoff revoke access equipment return",
  departments: "organization leads hierarchy members team manager",
  roles: "permissions grants inheritance access effective security",
  defaults: "new project type status starter board whiteboard card priority tags build profile",
  projectTypes: "presets templates category project identity",
  customFields: "schema fields types visible required profile fields workforce employee contact",
  versioning: "semver calendar project version policies",
  automations: "rules events triggers actions policy external review governance",
};

/** Only sections present in the caller's authorized navigation are indexed. */
export function buildStudioSettingsSearchEntries(
  sections: readonly StudioSettingsSectionDescriptor[],
): ClusterSettingsSearchEntry<StudioSettingsSection>[] {
  return sections.map((section) => ({
    id: "studio:" + section.key,
    section: section.key,
    label: section.label,
    description: section.group,
    keywords: STUDIO_SETTING_TERMS[section.key] || "",
  }));
}
