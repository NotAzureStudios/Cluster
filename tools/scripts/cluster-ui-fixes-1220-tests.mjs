import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const r = (path) => read(`packages/renderer/src/${path}`);
let checks = 0;
const check = (name, fn) => { fn(); checks += 1; };

check("search fields draw one icon and one box", () => {
  const toolbar = r("components/ClusterTableToolbar.tsx");
  assert.doesNotMatch(toolbar, /<ClusterIcon name="search"/);
  assert.doesNotMatch(toolbar, /ClusterIconButton label=\{clearLabel\}/, "the field's own clear button is the only one");
  assert.doesNotMatch(r("components/ClusterSettingsSearch.tsx"), /⌕/);
  assert.doesNotMatch(r("features/viewer/UnifiedPdfViewer.tsx"), /<label><ClusterIcon name="search" \/><ClusterSearchField/);
});

check("Inbox and Tickets can't be pinned next to their own taskbar buttons", () => {
  const pins = r("features/shell/pinned-tools.ts");
  assert.match(pins, /NOT_PINNABLE = new Set<AppScreen>\(\[[^\]]*"inbox", "tickets"\]\)/);
  assert.doesNotMatch(pins, /DEFAULT_PINNED_TOOLS_CSV = "[^"]*Inbox/);
});

check("What's on the toolbar is chosen in the account menu; open projects are off unless picked", () => {
  const bar = r("features/application/modules/ApplicationProjectTabs.tsx");
  assert.match(bar, /tabs=\{projectTabsShown && <TaskbarProjectTabs/);
  assert.ok(bar.indexOf("<TaskbarPinChooser") < bar.indexOf("<ClusterTaskbar"), "the chooser is in the account menu");
  assert.match(r("features/shell/pinned-tools.ts"), /export function showsProjectTabs/);
});

check("personal settings are still there after a reload", () => {
  assert.match(read("apps/server/src/app/server-routes-bootstrap.ts"), /user: \{ \.\.\.decorated, preferences: parseJsonRecord\(user\?\.preferences\) \}/);
});

check("YouTube's unspecified content type reads as Other", () => {
  assert.match(r("features/youtube/YouTubeAnalyticsTabs.tsx"), /replace\(\/\^creatorcontenttype\/, ""\)/);
});

check("profile projects include the projects a person worked in", () => {
  const people = r("features/people/PeoplePages.tsx");
  assert.match(people, /for \(const project of profileContext\?\.projectHistory \|\| \[\]\)/);
  assert.match(people, /className="pp-table"/, "teams are a table");
  assert.match(people, /<ClusterIcon name="discord" \/>/);
  assert.match(people, /<ClusterSegmentedControl label="Profile views"/);
});

check("team allocation left at the defaults isn't reported as overallocated", () => {
  const routes = read("apps/server/src/domains/users/team-routes.ts");
  assert.match(routes, /every\(\(membership: any\) => Number\(membership\.allocationPercent\) === 100\)/);
  assert.match(routes, /allocationUnset \? "unset"/);
});

check("people can be offboarded from their row", () => {
  assert.match(r("features/admin/AdminUsersPage.tsx"), /id: "offboard", label: "Offboard…"[^}]*requestOffboarding\(account\.id\)/);
  assert.match(r("features/settings/StudioOffboardingPanel.tsx"), /useState\(takeOffboardingRequest\)/);
});

check("chats pop out into the dock", () => {
  assert.match(r("features/chat/ChatPage.tsx"), /popOutChat\(room\.id\)/);
  assert.match(r("features/people/PeoplePages.tsx"), /popOutChat\(result\.id\)/);
  assert.match(r("features/application/ClusterApplication.tsx"), /chatDock\.length > 0 && <Suspense fallback=\{null\}><LazyChatDock me=\{activeUser\.id\} \/>/);
  const dock = r("features/chat/chat-dock.ts");
  assert.match(dock, /const MAX = 3;/);
  assert.match(dock, /try \{ localStorage\.setItem/, "storage failures never break the dock");
});

check("sign-in factors render without Admin styles", () => {
  const settings = r("features/settings/AccountSettingsPage.tsx");
  assert.match(settings, /className="st-factors"/);
  assert.doesNotMatch(settings, /server-session-list-v202">\{\(mfaStatus\.factors/);
  assert.match(r("features/settings/settings-workspace.css"), /\.st-factors \{/);
});

console.log(`ui fixes 12-20: ${checks} checks passed`);
