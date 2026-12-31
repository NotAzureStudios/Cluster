#!/usr/bin/env node
/* Notifications end to end, against an in-memory store: who hears about what,
   how it's worded, what can be done about it, and when it comes back. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tsImport } from "tsx/esm/api";

const src = (name) => tsImport(`../../apps/server/src/domains/notifications/${name}.ts`, import.meta.url);
const { classifyNotificationEvent, notificationWorthSending } = await src("notification-classify");
const { notificationWords, stackedTitle } = await src("notification-words");
const { evaluateNotificationPolicy, notificationQuietHoursActive } = await src("notification-policy");
const { notificationEscalationLevel, notificationEscalationPriority } = await src("notification-lifecycle");
const { createNotificationService } = await src("notification-service");
const { notificationGroupDelivery, notificationGroupFor, notificationLayout } = await tsImport("../../packages/shared/src/notification-contracts.ts", import.meta.url);
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
let passed = 0;
const check = (name, ok, detail) => { assert.ok(ok, detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`); passed += 1; };

/* ---------- an in-memory Prisma ---------- */
const value = (item) => item instanceof Date ? item.getTime() : item;
function matches(row, where = {}) {
  return Object.entries(where).every(([key, want]) => {
    if (key === "AND") return [want].flat().every((part) => matches(row, part));
    if (key === "OR") return want.some((part) => matches(row, part));
    if (key === "NOT") return !matches(row, want);
    const have = value(row[key] ?? null);
    if (want === null || typeof want !== "object" || want instanceof Date) return have === value(want);
    return Object.entries(want).every(([op, right]) => op === "in" ? right.includes(have) : op === "notIn" ? !right.includes(have) : op === "not" ? have !== value(right)
      : op === "lte" ? have !== null && have <= value(right) : op === "lt" ? have !== null && have < value(right) : op === "gt" ? have !== null && have > value(right) : op === "gte" ? have !== null && have >= value(right)
      : op === "contains" ? String(have || "").toLowerCase().includes(String(right).toLowerCase()) : true);
  });
}
function store(tables = {}) {
  let serial = 0;
  const model = (name) => {
    const rows = tables[name] ||= [];
    const sorted = (found, orderBy) => { const [[key, way]] = orderBy ? Object.entries([orderBy].flat()[0]) : [[null]]; return key ? [...found].sort((a, b) => (value(a[key]) - value(b[key])) * (way === "desc" ? -1 : 1)) : found; };
    return {
      findMany: async ({ where, orderBy, take } = {}) => sorted(rows.filter((row) => matches(row, where)), orderBy).slice(0, take ?? Infinity).map((row) => ({ ...row })),
      findUnique: async ({ where }) => { const row = rows.find((entry) => matches(entry, where)); return row ? { ...row } : null; },
      createManyAndReturn: async ({ data, skipDuplicates }) => { const made = []; for (const entry of data) { try { made.push(await model(name).create({ data: entry })); } catch (error) { if (!skipDuplicates || error.code !== "P2002") throw error; } } return made; },
      create: async ({ data }) => {
        if (data.activityEventId && rows.some((entry) => entry.userId === data.userId && entry.activityEventId === data.activityEventId)) throw Object.assign(new Error("unique"), { code: "P2002" });
        const row = { id: `${name}${serial += 1}`, readAt: null, dismissedAt: null, snoozedUntil: null, acknowledgedAt: null, announcedAt: null, audience: null, escalationLevel: 0, createdAt: new Date(), ...data }; rows.push(row); return { ...row }; },
      updateMany: async ({ where, data }) => { const hit = rows.filter((row) => matches(row, where)); for (const row of hit) Object.assign(row, data); return { count: hit.length }; },
    };
  };
  return new Proxy({ tables }, { get: (target, name) => name in target ? target[name] : name === "then" ? undefined : model(name) });
}
const person = (id, displayName, preferences = {}) => ({ id, displayName, username: displayName.toLowerCase(), avatarUrl: null, archived: false, accountState: "ACTIVE", preferences: JSON.stringify(preferences) });
const alex = person("alex", "Alex"), casey = person("casey", "Casey"), robin = person("robin", "Robin");
const event = (extra) => ({ id: `e${Math.random()}`, userId: "casey", user: casey, type: "updated", entityType: "card", entityId: "c1", title: "Card updated", message: "Raft physics", metadata: {}, createdAt: new Date(), ...extra });
const words = (extra, recipientId = "alex", subject = null) => { const made = event(extra); return notificationWords(made, { recipientId, signal: classifyNotificationEvent(made).signal, subject }); };

/* ---------- urgency and category come from what happened, not from what people typed ---------- */
{
  const scary = classifyNotificationEvent(event({ type: "comment", title: "Card commented", message: "critical crash: security breach, overdue, failed", metadata: { priority: "critical" } }));
  check("a scary card name doesn't make its notification urgent", scary.priority === "normal" && scary.signal === "comment" && !scary.requiresAction, scary);
  check("a failed backup is red", classifyNotificationEvent(event({ type: "backup_failed", entityType: "backup", title: "Backup failed" })).priority === "critical");
  check("a finished thing doesn't ask for anything", !classifyNotificationEvent(event({ type: "approval_approved", title: "Time off approved" })).requiresAction && !classifyNotificationEvent(event({ title: "Required knowledge satisfied", metadata: { notificationSignal: "resolved" } })).requiresAction);
  check("a request does", classifyNotificationEvent(event({ type: "approval_requested", entityType: "time_off", title: "Time off requested" })).requiresAction);
  check("being given a task is news, not a question", !classifyNotificationEvent(event({ type: "work_assignment_changed", title: "Work assigned" })).requiresAction);
  check("told not to notify means not", !notificationWorthSending(event({ metadata: { notifyInbox: false, userIds: ["alex"] } })));
}

/* ---------- wording ---------- */
check("comments say who and on what", words({ type: "comment", title: "Card commented" }).title === "Casey commented on Raft physics");
check("replies too", words({ type: "comment_reply", title: "Card thread update", message: null }, "alex", "Raft physics").title === "Casey replied on Raft physics");
check("a mention is yours alone", words({ type: "comment", title: "Card thread update", message: null, metadata: { mentionedUserIds: ["alex"] } }, "alex", "Raft physics").title === "Casey mentioned you on Raft physics"
  && words({ type: "comment", title: "Card thread update", message: null, metadata: { mentionedUserIds: ["alex"] } }, "robin", "Raft physics").title === "Casey commented on Raft physics");
check("assignments speak to you", words({ type: "work_assignment_changed", title: "Work assigned", metadata: { assigneeId: "alex" } }).title === "Casey assigned you Raft physics"
  && words({ type: "work_assignment_changed", title: "Work unassigned", metadata: { previousAssigneeId: "alex", assigneeId: null } }).title === "Casey took you off Raft physics");
{
  const moved = words({ type: "moved", title: "Card moved", message: "Raft physics: Todo → Doing" });
  check("a move keeps where it went", moved.title === "Casey moved Raft physics" && moved.message === "Todo → Doing" && moved.subject === "Raft physics", moved);
}
check("the system's own words stay", words({ user: null, userId: null, title: "Backup finished", message: null }).title === "Backup finished");
check("an answer names what was asked", words({ type: "approval_rejected", entityType: "schedule_block", title: "Time off: Family trip rejected", message: "" }).title === "Casey declined Time off: Family trip");
check("several become one line", stackedTitle("Robin", "uploaded", "file", 3) === "Robin uploaded 3 files" && stackedTitle("Robin", "mentioned you on", "card", 2) === null);

/* ---------- five groups, three switches ---------- */
check("needs you can't be hidden", notificationGroupDelivery({ notificationGroups: { needs: { show: false, popup: false } } }, "needs").show === true);
check("nothing hidden pops up", !notificationGroupDelivery({ notificationGroups: { studio: { show: false, popup: true, phone: true } } }, "studio").popup);
check("out of the box, people and requests pop up and the rest waits", ["needs", "messages"].every((group) => notificationGroupDelivery({}, group).popup) && ["following", "studio", "system"].every((group) => !notificationGroupDelivery({}, group).popup));
check("groups", notificationGroupFor({ requiresAction: true, entityType: "card" }) === "needs" && notificationGroupFor({ entityType: "chat_conversation", signal: "mention", category: "mentions" }) === "messages"
  && notificationGroupFor({ signal: "comment" }) === "messages" && notificationGroupFor({ signal: "comment" }, "following") === "following" && notificationGroupFor({ tool: "youtube" }) === "studio" && notificationGroupFor({ tool: "system" }) === "system");
check("layout falls back to cards with what needs you first", JSON.stringify(notificationLayout({ notificationLayout: { style: "huge", order: "time" } })) === JSON.stringify({ style: "cards", order: "time", quotes: true, panel: "popover" }));

const policy = (preferences, input = {}, now = new Date("2026-12-28T15:00:00Z"), timezone = "UTC") => evaluateNotificationPolicy({ preferences: JSON.stringify(preferences), workingPattern: { timezone } }, { group: "needs", category: "work", priority: "medium", signal: "mention", ...input }, now);
check("turning pop-ups off keeps it in the list", policy({ notificationGroups: { needs: { popup: false } } }).show && !policy({ notificationGroups: { needs: { popup: false } } }).popup && policy({ notificationGroups: { needs: { popup: false } } }).phone);
{
  const quiet = { userQuietHoursEnabled: true, userQuietHoursStart: "22:00", userQuietHoursEnd: "07:00" }, night = new Date("2026-12-28T04:00:00Z");
  check("quiet hours hold pop-ups and phone, in the person's own time", !policy(quiet, {}, night).popup && !policy(quiet, {}, night).phone && policy(quiet, {}, night, "Asia/Tokyo").popup);
  check("critical gets through unless they said nothing does", policy(quiet, { priority: "critical" }, night).popup && !policy({ ...quiet, notificationQuietHoursBehavior: "silent" }, { priority: "critical" }, night).popup);
  check("an unknown timezone falls back to UTC", notificationQuietHoursActive({ preferences: JSON.stringify(quiet), workingPattern: { timezone: "Fake/Zone" } }, night));
  check("a serious security problem always arrives", policy({ ...quiet, notificationsPausedUntil: "2027-01-01T00:00:00Z", notificationGroups: { system: { show: false } } }, { group: "system", category: "system", signal: "security", priority: "critical" }, night).popup);
}
check("a pause holds everything until it's over", !policy({ notificationsPausedUntil: "2026-12-28T16:00:00Z" }).popup && policy({ notificationsPausedUntil: "2026-12-28T14:00:00Z" }).popup);
{
  const quieter = { notificationProjectModes: { p1: "important" } };
  check("a quieter project keeps only what matters", !policy(quieter, { group: "following", signal: "activity", priority: "normal", projectId: "p1" }).show && policy(quieter, { group: "following", signal: "review", priority: "high", projectId: "p1" }).show && policy(quieter, { projectId: "p1" }).show);
}
check("waiting never turns red", notificationEscalationPriority(3, "normal") === "high" && notificationEscalationLevel({ requiresAction: true, createdAt: new Date(Date.now() - 8 * 86_400_000) }) === 3 && notificationEscalationLevel({ requiresAction: true, createdAt: new Date(Date.now() - 3_600_000) }) === 0);

/* ---------- one path for everything ---------- */
const base = (more = {}) => store({ user: [alex, casey, robin].map((entry) => ({ ...entry })), ...more });
function started(prisma) {
  const service = createNotificationService({ prisma }), live = [], outside = [];
  service.subscribe("alex", (item) => live.push(item));
  service.addExternalDeliveryHandler((record) => { outside.push(record); });
  return { service, live, outside, inbox: prisma.tables.notificationInboxItem };
}
{
  const prisma = base({ entityComment: [{ id: "k1", entityType: "card", entityId: "c1", body: "Is six planks enough?", threadRootId: "k1", deletedAt: null }], card: [{ id: "c1", title: "Raft physics" }] });
  const { service, live, outside } = started(prisma);
  await service.materialize(event({ id: "a1", type: "comment", title: "Card thread update", message: null, metadata: { userIds: ["alex", "robin", "casey"], mentionedUserIds: ["alex"], mention: true, notifyInbox: true, commentId: "k1", threadRootId: "k1" } }));
  const mine = prisma.tables.notificationInboxItem.find((row) => row.userId === "alex"), theirs = prisma.tables.notificationInboxItem.find((row) => row.userId === "robin");
  check("nobody hears about their own comment", !prisma.tables.notificationInboxItem.some((row) => row.userId === "casey"));
  check("the mention needs one person and is a message to the other", mine.audience === "needs" && theirs.audience === "messages" && theirs.signal === "comment");
  check("it pops up with who, what they said, and a way to answer", live.length === 1 && live[0].popup && live[0].person?.name === "Casey" && live[0].quote === "Is six planks enough?" && live[0].actions[0].id === "reply" && live[0].actions[0].body.parentCommentId === "k1", live[0]);
  check("phones get the same words and buttons", outside.some((record) => record.userId === "alex" && record.quote && record.metadata.notificationPolicy.phone === true && record.actions[0].path === "/api/entity-comments"));
  await service.materialize(event({ id: "a1", type: "comment", title: "Card thread update", metadata: { userIds: ["alex"], notifyInbox: true } }));
  check("a retried event isn't announced twice", live.length === 1 && prisma.tables.notificationInboxItem.filter((row) => row.userId === "alex").length === 1);
  prisma.tables.entityComment[0].deletedAt = new Date();
  const later = (await service.list("alex", { limit: 10, includeRead: true, visibilityBypass: false })).items.find((item) => item.id === mine.id);
  check("a deleted comment is never quoted", later.quote === null && !later.actions.some((action) => action.id === "reply"));
}
{
  // Written straight to the inbox, as chat, YouTube and access requests do.
  const prisma = base({ notificationInboxItem: [
    { id: "n1", userId: "alex", category: "approvals", priority: "high", title: "Scoped Project grant needs review", entityType: "project", entityId: "p1", groupKey: "scoped-grant:g1", requiresAction: true, metadata: "{}", createdAt: new Date(), announcedAt: null, snoozedUntil: null, dismissedAt: null, readAt: null, acknowledgedAt: null, audience: null, escalationLevel: 0 },
    { id: "n2", userId: "alex", category: "activity", priority: "normal", title: "Channel is taking off", entityType: "youtube_video", entityId: "v1", tool: "youtube", signal: "youtube-hot", metadata: "{}", createdAt: new Date(), announcedAt: null, snoozedUntil: null, dismissedAt: null, readAt: null, acknowledgedAt: null, audience: null, escalationLevel: 0 },
  ], studioScopedGrantRequest: [{ id: "g1", status: "pending", requestedById: "casey", subjectUserId: "robin" }] });
  prisma.tables.user[0].preferences = JSON.stringify({ notificationGroups: { studio: { show: false } } });
  const { service, live, outside, inbox } = started(prisma);
  check("nothing shows until it has been through the person's settings", (await service.list("alex", { limit: 10, includeRead: true })).items.length === 0);
  await service.announceWaiting();
  check("rows written directly pop up and reach phones too", live.length === 1 && live[0].id === "n1" && live[0].popup && outside.length === 1);
  check("a hidden group is put away", inbox[1].dismissedAt && inbox[1].audience === "studio");
  check("a request can be approved in one press, with a reason on the record", live[0].actions.map((action) => action.id).join() === "approve,decline" && live[0].actions[0].body.reason.length >= 8 && live[0].actions[1].input.min === 8);
  await service.announceWaiting();
  check("and is announced once", live.length === 1);

  await service.snooze("alex", ["n1"], new Date(Date.now() - 1));
  await service.announceWaiting();
  check("a snooze comes back as new, at the top, and pops up", live.length === 2 && live[1].id === "n1" && live[1].popup && !live[1].read && !inbox[0].snoozedUntil && JSON.parse(inbox[0].metadata).reminderOf, live[1]);

  prisma.tables.studioScopedGrantRequest[0].status = "approved";
  const [answered] = (await service.list("alex", { limit: 10, includeRead: true })).items;
  check("answered by someone else, it stops asking", answered.acknowledgedAt && answered.read && !answered.actions.length && inbox[0].acknowledgedAt);
}
{
  const own = base({ notificationInboxItem: [], studioScopedGrantRequest: [{ id: "g1", status: "pending", requestedById: "alex", subjectUserId: "robin" }] });
  const { service, live } = started(own);
  const row = await own.notificationInboxItem.create({ data: { userId: "alex", category: "approvals", priority: "high", title: "Review", entityType: "project", entityId: "p", groupKey: "scoped-grant:g1", requiresAction: true, metadata: "{}" } });
  service.publishRecord(row);
  await new Promise((resolve) => setTimeout(resolve, 20));
  check("nobody is offered approval of their own request", live.length === 1 && !live[0].actions.length);
}
{
  const at = (minutes) => new Date(Date.now() - minutes * 60_000);
  const upload = (id, minutes, subject) => ({ id, userId: "alex", category: "activity", priority: "normal", title: `Robin uploaded ${subject}`, entityType: "library", entityId: id, signal: "activity", tool: "library", audience: "following", actorLabel: "Robin", projectId: "p1", projectLabel: "Raft", metadata: JSON.stringify({ actorId: "robin", verb: "uploaded", noun: "file", subject }), createdAt: at(minutes), announcedAt: at(minutes), snoozedUntil: null, dismissedAt: null, readAt: null, acknowledgedAt: null, requiresAction: false, escalationLevel: 0 });
  const prisma = base({ notificationInboxItem: [upload("u1", 1, "plank.fbx"), upload("u2", 2, "rope.fbx"), upload("u3", 3, "sail.png"),
    { ...upload("r1", 90, "Trailer"), title: "Casey asked you to review Trailer", audience: "needs", requiresAction: true, entityType: "review_asset", entityId: "v1", resourceKind: "review_asset", resourceId: "v1", signal: "review", metadata: JSON.stringify({ actorId: "casey", subject: "Trailer" }) },
    { ...upload("z1", 5, "later"), snoozedUntil: new Date(Date.now() + 3_600_000), groupKey: "z" }],
    reviewAsset: [{ id: "v1", approvalState: "pending", versionNumber: 2, updatedAt: new Date(), reviewerId: "alex" }] });
  const { service } = started(prisma);
  const reader = (layout) => ({ id: "alex", preferences: JSON.stringify({ notificationLayout: layout }) });
  const feed = await service.feed(reader({}), { filter: "all", limit: 40 });
  check("what needs you comes first, whatever its age", feed.sections[0].key === "needs" && feed.sections[0].items[0].id === "r1" && feed.sections[0].items[0].actions.map((action) => action.label).join() === "Approve,Ask for changes", feed.sections[0]);
  check("three uploads fold into one", feed.sections[1].items.length === 1 && feed.sections[1].items[0].title === "Robin uploaded 3 files" && feed.sections[1].items[0].stack.length === 2, feed.sections[1]);
  check("approving names the version they saw", feed.sections[0].items[0].actions[0].body.expectedVersionNumber === 2);
  check("a snoozed one is only under Snoozed", !JSON.stringify(feed).includes('"z1"') && (await service.feed(reader({}), { filter: "snoozed", limit: 40 })).sections[0].items[0].id === "z1");
  const byProject = await service.feed(reader({ order: "project" }), { filter: "all", limit: 40 });
  check("or sorted by project, or just by time", byProject.sections.length === 1 && byProject.sections[0].label === "Raft" && !(await service.feed(reader({ order: "time" }), { filter: "all", limit: 40 })).sections.some((section) => section.key === "needs"));
  check("the counts are by group", (await service.feed(reader({}), { filter: "all", limit: 40 })).summary.groups.following === 3);
}

/* ---------- the apps ---------- */
const tabs = read("packages/renderer/src/features/application/modules/ApplicationProjectTabs.tsx"), inbox = read("packages/renderer/src/features/notifications/NotificationInboxPage.tsx");
const feedHook = read("packages/renderer/src/features/notifications/use-notification-feed.ts"), navigation = read("packages/renderer/src/features/notifications/notification-navigation.ts");
check("the bell and the page are the same list", /NotificationPanel/.test(tabs) && /useNotificationFeed/.test(inbox) && /useNotificationFeed/.test(read("packages/renderer/src/features/notifications/NotificationPanel.tsx")));
check("private titles are read fresh, never from a kept copy", /await api<NotificationFeed>\(path\(\)\)/.test(feedHook) && !/queryApi/.test(feedHook));
check("losing access clears the list without a new notification", /useResourceChangeRefresh\(\(\) => void feed\.load\(\)/.test(inbox) && !/"card"/.test(inbox));
check("an answer that arrives late can't undo a newer one", /if \(ticket === sequence\.current\) \{ setFeed\(next\)/.test(feedHook) && /if \(update\) \{ sequence\.current \+= 1;/.test(feedHook));
check("an exact thing that's gone isn't swapped for its project", /if \(source \|\| stringValue\(item\.entityId\) \|\| stringValue\(item\.cardId\)\) return null/.test(navigation) && /That isn't available any more/.test(read("packages/renderer/src/features/notifications/open-notification.ts")));
check("the server decides what may pop up", /item\.popup && !item\.read/.test(tabs) && !/quietHours|notificationGroupDelivery/.test(tabs));
check("each account gets its own list", /<LazyNotificationCenterPage key=\{activeUser\.id\}/.test(read("packages/renderer/src/features/application/ClusterApplication.tsx")));
const preferences = read("apps/server/src/domains/users/user-preference-routes.ts");
check("older apps can still save settings that are gone", /"notificationCategoryDelivery", "notificationMobilePush"\] as const/.test(preferences) && /notificationGroups: z\.partialRecord/.test(preferences));
const windows = read("apps/desktop/Platform/Windows/WindowsIntegration.cs"), phone = read("apps/ios/Cluster/Core/Push.swift"), push = read("apps/server/src/domains/push/push-routes.ts");
check("Windows notifications carry the buttons and a reply box", /<input id=/.test(windows) && /UserInput\.TryGetValue\("text"/.test(windows) && /notification-action/.test(read("apps/desktop/Features/Web/WebPane.axaml.cs")));
check("the phone knows every set of buttons the server names", [...push.matchAll(/"(CLUSTER_[A-Z]+)"/g)].every(([, name]) => phone.includes(`"${name}"`)));
console.log(`${passed}/${passed} notification checks passed`);
