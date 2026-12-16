import type { SettingsSection } from "../application/application-models";

export type AccountSettingsDomain = "Account" | "Preferences" | "My studio";

/* The one list of Account settings pages: order, grouping and labels. */
export const ACCOUNT_SETTINGS_SECTIONS = [
  { key: "profile", label: "Profile", description: "Name, contact details and what others see.", domain: "Account", order: 10 },
  { key: "privacy", label: "Privacy & security", description: "Presence, personal data, sign-in, sessions and Security PIN.", domain: "Account", order: 20 },
  { key: "notifications", label: "Notifications", description: "Delivery, reminders, quiet hours and project controls.", domain: "Preferences", order: 40 },
  { key: "appearance", label: "Appearance", description: "Theme, type, density, color and device performance.", domain: "Preferences", order: 50 },
  { key: "navigation", label: "Navigation & shortcuts", description: "Start screen, search, pinned tools and keyboard shortcuts.", domain: "Preferences", order: 60 },
  { key: "accessibility", label: "Accessibility", description: "Motion, target size, focus and contrast.", domain: "Preferences", order: 90 },
  { key: "desktop", label: "Desktop", description: "Startup, tray, close, links and notifications.", domain: "Preferences", order: 100 },
  { key: "forms", label: "My forms", description: "Assigned forms, responses and review outcomes.", domain: "My studio", order: 105 },
  { key: "git", label: "Git access", description: "Tokens for cloning and pushing studio repositories.", domain: "My studio", order: 108 },
  { key: "licenses", label: "My resources", description: "Equipment, license seats and game keys.", domain: "My studio", order: 110 },
] as const satisfies ReadonlyArray<{
  key: SettingsSection;
  label: string;
  description: string;
  domain: AccountSettingsDomain;
  order: number;
}>;

export type AccountSettingsSectionDefinition = (typeof ACCOUNT_SETTINGS_SECTIONS)[number];

export function buildAccountSettingsSections(meta: Record<SettingsSection, string>) {
  return ACCOUNT_SETTINGS_SECTIONS.map((section) => ({
    key: section.key,
    label: section.label,
    description: section.description,
    domain: section.domain,
    meta: meta[section.key],
  }));
}
