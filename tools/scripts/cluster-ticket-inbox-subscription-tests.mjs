// Subscribing to ticket inboxes: one, several or all, and only for tickets you can see.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const contracts = await import("../../packages/shared/src/notification-contracts.ts");
const { canSeeTicket } = await import("../../apps/server/src/domains/portal/ticket-visibility.ts");
const routes = read("../../apps/server/src/domains/portal/portal-requests-routes.ts");
const preferences = read("../../apps/server/src/domains/users/user-preference-routes.ts");
const server = read("../../apps/server/src/app/cluster-server.ts");
const workflow = read("../../apps/server/src/domains/studio-systems/studio-workflow-routes.ts");
const menu = read("../../packages/renderer/src/features/tickets/TicketInboxNotificationMenu.tsx");
const page = read("../../packages/renderer/src/features/tickets/TicketsPage.tsx");
const app = read("../../packages/renderer/src/features/application/ClusterApplication.tsx");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const { ticketInboxFor, normalizeTicketInboxSubscriptions: normalize, ticketInboxSubscribed: subscribed } = contracts;
check("each ticket comes in through one inbox", ticketInboxFor({ audience: "player", kind: "bug" }) === "players"
  && ticketInboxFor({ audience: "client", kind: "request" }) === "clients"
  && ticketInboxFor({ audience: "player", kind: "application" }) === "applications");
check("all stands alone, and unknown inboxes are dropped", JSON.stringify(normalize(["clients", "all"])) === '["all"]'
  && JSON.stringify(normalize(["clients", "nope", "players", "clients"])) === '["players","clients"]'
  && JSON.stringify(normalize("players")) === "[]");
check("a subscription matches its inbox, and all matches every inbox", subscribed(["players"], "players") && !subscribed(["players"], "clients") && subscribed(["all"], "applications") && !subscribed(undefined, "players"));

const me = { manager: false, userId: "u1", teamIds: ["t1"], departmentIds: ["d1"] };
check("subscribers only hear about tickets they could open", canSeeTicket(me, {})
  && canSeeTicket(me, { teamId: "t1" }) && canSeeTicket(me, { departmentId: "d1" }) && canSeeTicket(me, { assigneeUserId: "u1" })
  && !canSeeTicket(me, { teamId: "t2" }) && !canSeeTicket(me, { assigneeUserId: "u2" }) && !canSeeTicket(me, { departmentId: "d2" })
  && canSeeTicket({ ...me, manager: true }, { assigneeUserId: "u2", teamId: "t2" }));

check("new player and client tickets tell subscribers; replies don't", (routes.match(/body\.title, true\);/g) || []).length === 1
  && (routes.match(/\$\{body\.title\}`, true\);/g) || []).length === 1
  && /"New reply on a ticket", `\$\{row\.code\} · \$\{row\.title\}`, false, posted\.id\);/.test(routes));
check("subscribers need Tickets and are checked against the ticket", /hasToolPermission\(user, role, "tickets", "view"\)/.test(routes) && /scope && canSeeTicket\(scope, row\)/.test(routes));
check("whoever the ticket is routed to isn't told twice", /notifySubscribers\(row, userIds\)/.test(routes) && /skip\.has\(String\(user\.id\)\)/.test(routes));
check("subscription notifications go to Work, where Settings sends them", /notificationCategory: "work"/.test(routes) && /notificationTool: "tickets"/.test(routes) && !/ticketInboxSubscription: true[^}]*requiresAction/.test(routes));
check("new applications tell subscribers, apart from admins who already heard", /portalTickets\.ticketCreated\(created\.request, input\.notifiedUserIds/.test(server) && /notifiedUserIds: adminIds/.test(workflow));
check("the preference accepts only known inboxes and is kept tidy", preferences.includes(`ticketInboxSubscriptions: z.array(z.enum(${JSON.stringify(["all", ...contracts.CLUSTER_TICKET_INBOXES]).replaceAll(",", ", ")})).max(4)`) && /chosen\.includes\("all"\) \? \["all"\]/.test(preferences));
check("Tickets has a bell for its inboxes", /icon="bell"/.test(menu) && /ticketInboxSubscriptions: next/.test(menu) && page.includes("<TicketInboxNotificationMenu") && /<LazyTicketsPage currentUserId=\{activeUser\.id\} currentUser=\{activeUser\} onUserUpdated=/.test(app));

console.log(`\n${passed} ticket inbox subscription checks passed.`);
