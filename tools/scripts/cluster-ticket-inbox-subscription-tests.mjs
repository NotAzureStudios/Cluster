// Subscribing to ticket inboxes: one, several or all, and only for tickets you can see.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const contracts = await import("../../packages/shared/src/notification-contracts.ts");
const { canSeeTicket } = await import("../../apps/server/src/domains/portal/ticket-visibility.ts");
const service = read("../../apps/server/src/domains/portal/ticket-service.ts");
const preferences = read("../../apps/server/src/domains/users/user-preference-routes.ts");
const menu = read("../../packages/renderer/src/features/tickets/TicketInboxNotificationMenu.tsx");
const page = read("../../packages/renderer/src/features/tickets/TicketsPage.tsx");
const app = read("../../packages/renderer/src/features/application/ClusterApplication.tsx");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const { ticketInboxFor, normalizeTicketInboxSubscriptions: normalize, ticketInboxSubscribed: subscribed } = contracts;
check("each ticket comes in through one inbox", ticketInboxFor({ audience: "player", kind: "bug" }) === "players"
  && ticketInboxFor({ audience: "client", kind: "request" }) === "clients"
  && ticketInboxFor({ audience: "player", kind: "application" }) === "applications"
  && ticketInboxFor({ audience: "player", kind: "contact" }) === "contact");
check("all stands alone, and unknown inboxes are dropped", JSON.stringify(normalize(["clients", "all"])) === '["all"]'
  && JSON.stringify(normalize(["clients", "nope", "players", "clients"])) === '["players","clients"]'
  && JSON.stringify(normalize("players")) === "[]");
check("a subscription matches its inbox, and all matches every inbox", subscribed(["players"], "players") && !subscribed(["players"], "clients") && subscribed(["all"], "applications") && !subscribed(undefined, "players"));

const me = { manager: false, userId: "u1", teamIds: ["t1"], departmentIds: ["d1"] };
check("subscribers only hear about tickets they could open", canSeeTicket(me, {})
  && canSeeTicket(me, { teamId: "t1" }) && canSeeTicket(me, { departmentId: "d1" }) && canSeeTicket(me, { assigneeUserId: "u1" })
  && !canSeeTicket(me, { teamId: "t2" }) && !canSeeTicket(me, { assigneeUserId: "u2" }) && !canSeeTicket(me, { departmentId: "d2" })
  && canSeeTicket({ ...me, manager: true }, { assigneeUserId: "u2", teamId: "t2" }));

check("only a new ticket tells subscribers, and only those who could open it", /if \(options\.isNew\) await notifySubscribers\(row, \[\.\.\.userIds, \.\.\.\(options\.notified \|\| \[\]\)\]\)/.test(service) && /scope && canSeeTicket\(scope, row\)/.test(service));
check("subscription notifications go to Work, where Settings sends them", /notificationTool: "tickets", notificationCategory: "work"/.test(service));
check("every inbox can be subscribed to, all together too", preferences.includes('z.enum(["all", ...CLUSTER_TICKET_INBOXES])).max(CLUSTER_TICKET_INBOXES.length)') && normalize(contracts.CLUSTER_TICKET_INBOXES).length === contracts.CLUSTER_TICKET_INBOXES.length);
check("Tickets has a bell for its inboxes", /icon="bell"/.test(menu) && /ticketInboxSubscriptions: next/.test(menu) && page.includes("<TicketInboxNotificationMenu") && /<LazyTicketsPage currentUserId=\{activeUser\.id\} currentUser=\{activeUser\} onUserUpdated=/.test(app));

console.log(`\n${passed} ticket inbox subscription checks passed.`);
