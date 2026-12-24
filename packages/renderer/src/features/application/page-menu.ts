import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { pageMenus } from "../../components/cluster-menu-service";
import type { ClusterIconName } from "../../components/ClusterIcon";
import { copyClusterText } from "../../core/clipboard";
import { APP_SIDEBAR_SECTIONS, canOpenScreen, createNavigationState, navigationHash, routeDefinition, screenLabel, sidebarRouteDefinitions, type AppScreen } from "../../core/navigation";
import { CLUSTER_OPEN_CONTEXTUAL_HELP_EVENT } from "../help/contextual-help";

/** Places outside the sidebar's own lists. */
const TOP: AppScreen[] = ["dashboard", "mywork", "chat", "contacts", "tickets", "projects"];
const PERSONAL: AppScreen[] = ["inbox", "myRecords", "downloads", "transfers", "people", "settings"];
const ICON: Partial<Record<AppScreen, ClusterIconName>> = { dashboard: "home", mywork: "check", chat: "comment", contacts: "book", tickets: "ticket", projects: "project", inbox: "bell", myRecords: "records", downloads: "download", transfers: "upload", people: "users", settings: "settings" };

/** Right-clicking empty space: getting around, the page's own actions, and every tool in one list. */
export function applicationPageMenu({ user, enabled, onSearch, onCreate }: { user: Parameters<typeof canOpenScreen>[0]; enabled: (flag: string) => boolean; onSearch: () => void; onCreate: () => void }): ClusterActionMenuItem[] {
  const go = (screen: AppScreen, separatorBefore = false): ClusterActionMenuItem => ({ id: `go-${screen}`, label: screenLabel(screen), icon: ICON[screen] || routeDefinition(screen).sidebar?.icon, separatorBefore, onSelect: () => { window.location.hash = navigationHash(createNavigationState(screen)); } });
  const open = (screens: AppScreen[]) => screens.filter((screen) => canOpenScreen(user, screen)).map((screen, index) => go(screen, index === 0));
  const tools = APP_SIDEBAR_SECTIONS.filter((section) => section.id !== "administration" && section.id !== "system").flatMap((section) => open(sidebarRouteDefinitions(section.id).filter(({ definition }) => !definition.sidebar?.featureFlag || enabled(definition.sidebar.featureFlag)).map(({ screen }) => screen)));
  const page = pageMenus(document.getElementById("cluster-main-content")).flatMap((menu) => menu.items.filter((item) => !/^refresh/i.test(item.label)).map((item) => ({ ...item, id: `page-${item.id}`, quick: false })));
  return [
    { id: "back", label: "Back", icon: "chevron-left", quick: true, shortcut: "Alt+←", onSelect: () => window.history.back() },
    { id: "forward", label: "Forward", icon: "chevron-right", quick: true, shortcut: "Alt+→", onSelect: () => window.history.forward() },
    { id: "refresh", label: "Refresh", icon: "refresh", quick: true, shortcut: "F5", onSelect: () => window.location.reload() },
    { id: "copy-page", label: "Copy link to this page", icon: "link", quick: true, onSelect: () => copyClusterText(window.location.href).then(() => undefined) },
    { id: "create", label: "Create…", icon: "plus", onSelect: onCreate },
    { id: "search", label: "Search", icon: "search", shortcut: "Mod+K", onSelect: onSearch },
    { id: "go", label: "Go to", icon: "grid", items: [...open(TOP).map((item) => ({ ...item, separatorBefore: false })), ...tools, ...open(PERSONAL), ...(user?.isAdmin ? [{ ...go("admin", true), label: "Admin", icon: "tools" as const }] : [])] },
    ...page.map((item, index) => index ? item : { ...item, separatorBefore: true }),
    { id: "help", label: "Help with this page", icon: "info", separatorBefore: true, onSelect: () => { window.dispatchEvent(new Event(CLUSTER_OPEN_CONTEXTUAL_HELP_EVENT)); } },
  ];
}
