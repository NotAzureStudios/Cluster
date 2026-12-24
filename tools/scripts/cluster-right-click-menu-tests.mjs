// The right-click menu, plain error text and the shared page chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ts = createRequire(import.meta.url)("typescript");
const read = (file) => fs.readFileSync(path.join(root, "packages/renderer/src", file), "utf8");
function load(file, globals = {}) {
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: () => ({}), ...globals });
  return module.exports;
}
let passed = 0;
const test = (name, run) => { run(); passed += 1; console.log("PASS", name); };

const { plainErrorText } = load("core/plain-error.ts");
test("network errors name the service, not the system call", () => {
  assert.equal(plainErrorText("getaddrinfo ENOTFOUND oauth2.googleapis.com"), "The server can't reach Google. Check its internet connection.");
  assert.equal(plainErrorText("connect ECONNREFUSED git.example.dev:3000"), "Nothing answered at git.example.dev. It may be stopped.");
  assert.equal(plainErrorText("connect ECONNREFUSED 10.0.0.1:5432"), "Nothing answered at the other service. It may be stopped.");
  assert.equal(plainErrorText("request to https://api.github.com/x failed, reason: read ECONNRESET"), "The connection to GitHub dropped. Try again.");
  assert.equal(plainErrorText("fetch failed"), "Couldn't connect. Try again.");
});
test("ordinary messages stay as written", () => {
  for (const text of ["Name is required.", "This file fetch failed because it was moved.", ""]) assert.equal(plainErrorText(text), text);
});

const menu = load("components/cluster-menu-service.ts");
test("a right-click opens the nearest menu, once", () => {
  let prevented = 0;
  const target = { closest: () => null };
  const event = { defaultPrevented: false, shiftKey: false, target, clientX: 5, clientY: 6, preventDefault() { prevented += 1; this.defaultPrevented = true; } };
  menu.openClusterMenu(event, "Card", [{ id: "a", label: "A", onSelect() {} }]);
  menu.openClusterMenu(event, "Board", [{ id: "b", label: "B", onSelect() {} }]);
  assert.equal(prevented, 1);
  assert.equal(menu.readClusterMenu().label, "Card");
  menu.closeClusterMenu();
  assert.equal(menu.readClusterMenu(), null);
});
test("text boxes and Shift keep the browser's menu", () => {
  const over = (match) => ({ shiftKey: false, target: { closest: () => match } });
  assert.equal(menu.keepsBrowserMenu(over({})), true);
  assert.equal(menu.keepsBrowserMenu(over(null)), false);
  assert.equal(menu.keepsBrowserMenu({ shiftKey: true, target: { closest: () => null } }), true);
});
test("empty space takes only the page header's actions", () => {
  assert.match(read("components/cluster-menu-service.ts"), /querySelectorAll\("\.page-head \[data-cluster-menu\]"\)/);
});

test("counts of nothing are left out of page headers", () => {
  assert.match(read("components/ToolPageHeader.tsx"), /const shown = metrics\.filter/);
  assert.match(read("components/ProjectWorkspaceShell.tsx"), /const shown = metrics\.filter/);
});
test("every page takes its edges from one place", () => {
  for (const file of ["records/my-records", "downloads/downloads", "inventory/inventory", "transfers/transfers", "youtube/youtube", "chat/chat", "contacts/contacts", "tickets/ticket-inbox"]) {
    assert.match(read(`features/${file}.css`), /padding: var\(--cl-page-inset\)/, file);
  }
});
test("Calendar, Timeline and Scheduler share one control row", () => {
  for (const file of ["calendar/CalendarPage", "timeline/TimelineWorkspacePage", "time/TimeWorkspacePage"]) assert.equal((read(`features/${file}.tsx`).match(/className="cl-toolrow"/g) || []).length, 1, file);
});
console.log(`${passed}/${passed} right-click menu and page chrome checks passed`);
