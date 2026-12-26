import type { ClusterIconName } from "../../components/ClusterIcon";
import { APP_SCREENS, routeDefinition, screenLabel, type AppScreen } from "../../core/navigation";

/* Pinned tools: the pages on the taskbar, also opened with Alt+1–9.
   Stored in the userPinnedToolsCsv preference. Older saves hold names typed
   into a text box ("Home, My Work, Builds"), so reading accepts names, route
   ids and the old aliases; writing stores route ids. */

export const MAX_PINNED_TOOLS = 9;
/** Used when the preference was never saved or was left blank, as the old text box did. */
export const DEFAULT_PINNED_TOOLS_CSV = "Home, My Work, Projects";
/** Stored when every pin is removed, so an empty taskbar doesn't fall back to the defaults. */
const NONE = "none";
/** Saved beside the pages when open projects are shown on the taskbar too. */
const PROJECT_TABS = "project-tabs";

const LEGACY_ALIASES: Record<string, AppScreen> = {
  home: "dashboard", dashboard: "dashboard", "my work": "mywork", mywork: "mywork", projects: "projects",
  inbox: "inbox", notifications: "inbox", calendar: "calendar", timeline: "timeline", builds: "builds", qa: "qa", tickets: "tickets",
  scheduler: "scheduler", time: "scheduler", library: "library", people: "people", activity: "activity", operations: "admin", settings: "settings",
};

const ICONS: Partial<Record<AppScreen, ClusterIconName>> = {
  dashboard: "home", mywork: "check", chat: "comment", contacts: "book", tickets: "ticket", inbox: "bell",
  projects: "project", builds: "code", qa: "warning", people: "users", activity: "activity", settings: "settings", transfers: "download",
};

/* Pages that need a project open (a project, its boards, whiteboards) can't stand alone on the taskbar.
   Inbox and Tickets already have their own taskbar buttons, so a pin would show the same button twice. */
const NOT_PINNABLE = new Set<AppScreen>(["project", "board", "whiteboard", "inbox", "tickets"]);

const LOOKUP: Map<string, AppScreen> = (() => {
  const map = new Map<string, AppScreen>();
  for (const screen of APP_SCREENS) {
    map.set(screen.toLowerCase(), screen);
    map.set(screenLabel(screen).toLowerCase(), screen);
  }
  for (const [name, screen] of Object.entries(LEGACY_ALIASES)) map.set(name, screen);
  return map;
})();

export function isPinnableScreen(screen: AppScreen) {
  return !NOT_PINNABLE.has(screen);
}

export function pinnedToolIcon(screen: AppScreen): ClusterIconName {
  return (routeDefinition(screen).sidebar?.icon as ClusterIconName | undefined) || ICONS[screen] || "grid";
}

export function parsePinnedTools(csv: string | null | undefined): AppScreen[] {
  const value = String(csv ?? "").trim();
  if (value.toLowerCase() === NONE) return [];
  return (value || DEFAULT_PINNED_TOOLS_CSV)
    .split(",")
    .map((item) => LOOKUP.get(item.trim().toLowerCase()))
    .filter((item): item is AppScreen => Boolean(item) && isPinnableScreen(item as AppScreen))
    .filter((item, index, all) => all.indexOf(item) === index)
    .slice(0, MAX_PINNED_TOOLS);
}

export function showsProjectTabs(csv: string | null | undefined) {
  return String(csv ?? "").split(",").some((item) => item.trim() === PROJECT_TABS);
}

export function serializePinnedTools(screens: AppScreen[], projectTabs: boolean) {
  return [...screens.slice(0, MAX_PINNED_TOOLS), ...(projectTabs ? [PROJECT_TABS] : [])].join(", ") || NONE;
}

export function togglePinnedTool(current: AppScreen[], screen: AppScreen): AppScreen[] {
  if (current.includes(screen)) return current.filter((item) => item !== screen);
  if (!isPinnableScreen(screen) || current.length >= MAX_PINNED_TOOLS) return current;
  return [...current, screen];
}
