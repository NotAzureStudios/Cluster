import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Read start dates as someone west of UTC would, where a local-time read
// shows the day before.
process.env.TZ = "America/New_York";
const { formatEmployeeStartMonth, formatEmployeeStartDay, employeeStartDate } = await import("../../packages/renderer/src/features/people/people-start-date.ts");

let checks = 0;
function check(label, fn) { fn(); checks++; console.log("PASS", label); }
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

check("A start date on the 1st keeps its month west of UTC", () => {
  assert.equal(formatEmployeeStartMonth("2024-03-01T00:00:00.000Z", "en-US"), "March 2024");
  assert.equal(formatEmployeeStartDay("2024-03-01T00:00:00.000Z", "en-US"), "Mar 1, 2024");
  assert.equal(formatEmployeeStartDay(new Date("2025-01-01"), "en-US"), "Jan 1, 2025");
});
check("No or bad start date gives nothing to show", () => {
  for (const value of [null, undefined, "", "not a date"]) {
    assert.equal(employeeStartDate(value), null);
    assert.equal(formatEmployeeStartMonth(value), null);
    assert.equal(formatEmployeeStartDay(value), null);
  }
});
check("The profile header shows the employee start date, never the account date", () => {
  const hero = read("packages/renderer/src/features/people/ProfileHero.tsx");
  assert.match(hero, /formatEmployeeStartMonth\(person\.startDate\)/);
  assert.match(hero, /Started \{started\}/);
  assert.doesNotMatch(hero, /joinedAt|createdAt/);
  assert.doesNotMatch(hero, />Joined /);
});
check("The overview facts read the start date as a calendar day", () => {
  const pages = read("packages/renderer/src/features/people/PeoplePages.tsx");
  assert.match(pages, /push\("Start date", formatEmployeeStartDay\(profile\.startDate\)\)/);
});
check("Both profile views from the server carry the employee start date", () => {
  const server = read("apps/server/src/app/server-services-request-domain.ts");
  const publicProfile = server.slice(server.indexOf("function serializeUserPublicProfile"), server.indexOf("async function canViewPrivateUserProfile"));
  assert.match(publicProfile, /startDate: workforce\.startDate,/);
  const privateProfile = server.slice(0, server.indexOf("function serializeUserPublicProfile"));
  assert.match(privateProfile, /startDate: workforce\.startDate,/);
});
console.log(`${checks} profile start date checks passed`);
