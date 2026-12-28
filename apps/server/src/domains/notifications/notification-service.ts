import { runNotificationSideEffect } from "./notification-best-effort.js";
import {
  CLUSTER_DOMAIN_EVENTS,
  notificationGroupFor,
  notificationLayout,
  type NotificationFeed,
  type NotificationFeedFilter,
  type NotificationGroup,
  type NotificationItem,
} from "@cluster/shared";
import { buildCursorPage } from "../../core/cursor-pagination.js";
import { createNotificationRepository } from "./notification-repository.js";
import { createSubscriptionService, notificationWatchScope } from "../comments/subscription-service.js";
import { BoundedCache } from "../../core/bounded-cache.js";
import { createNotificationDetails, type NotificationDetail } from "./notification-actions.js";
import { classifyNotificationEvent, notificationWorthSending, parseObject, resourceAddressForNotification } from "./notification-classify.js";
import { evaluateNotificationPolicy, notificationsPausedUntil } from "./notification-policy.js";
import { notificationSubject, notificationWords, stackedTitle } from "./notification-words.js";
import {
  NOTIFICATION_RETENTION,
  notificationDigestSlot,
  notificationEscalationLevel,
  notificationEscalationPriority,
} from "./notification-lifecycle.js";

/** How often rows written straight to the inbox, and finished snoozes, are picked up. */
const ANNOUNCE_INTERVAL_MS = 5_000;
const OWN_ACTION_SIGNALS = new Set<string>(["announcement", "assignment", "mention", "review", "approval", "comment"]);
const NO_DETAIL: NotificationDetail = { person: null, quote: null, actions: [], settled: false };

const groupOf = (row: any): NotificationGroup => row.audience || notificationGroupFor(row);

function serialize(item: any, detail: NotificationDetail = NO_DETAIL): NotificationItem {
  const metadata = parseObject(item.metadata);
  return {
    id: item.id,
    type: item.category,
    category: item.category,
    priority: item.priority,
    title: item.title,
    message: item.message,
    read: Boolean(item.readAt),
    readAt: item.readAt,
    dismissedAt: item.dismissedAt,
    snoozedUntil: item.snoozedUntil,
    createdAt: item.createdAt,
    projectId: item.projectId,
    projectName: item.projectLabel,
    boardId: item.boardId,
    cardId: item.cardId,
    entityType: item.entityType,
    entityId: item.entityId,
    actor: item.actorLabel,
    groupKey: item.groupKey,
    tool: item.tool,
    signal: item.signal,
    requiresAction: Boolean(item.requiresAction),
    escalationLevel: Number(item.escalationLevel || 0),
    acknowledgedAt: item.acknowledgedAt,
    lastEscalatedAt: item.lastEscalatedAt,
    resource: item.resourceKind && item.resourceId ? {
      kind: item.resourceKind,
      id: item.resourceId,
      ...(item.resourceProjectId ? { projectId: item.resourceProjectId } : {}),
    } : null,
    metadata,
    group: groupOf(item),
    popup: parseObject(metadata.notificationPolicy).popup === true,
    person: detail.person,
    subject: metadata.subject || null,
    quote: detail.quote,
    actions: detail.actions,
  };
}

function safeZone(zone: unknown) {
  try { new Intl.DateTimeFormat("en-CA", { timeZone: String(zone) }); return String(zone); } catch { return "UTC"; }
}

/** Today, Yesterday, This week, Earlier — by the reader's own clock. */
function dayOf(at: Date, zone: string, now: Date) {
  const day = (value: Date) => Math.round(Date.parse(`${new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value)}T00:00:00Z`) / 86_400_000);
  const ago = day(now) - day(at);
  return ago <= 0 ? "Today" : ago === 1 ? "Yesterday" : ago < 7 ? "This week" : "Earlier";
}

/** Folds repeats into the newest: the same thing changing again, or one person doing the same thing to several. */
function stackItems(items: NotificationItem[]): NotificationItem[] {
  const stacks: NotificationItem[][] = [];
  const latest = new Map<string, NotificationItem[]>();
  for (const item of items) {
    const who = item.person?.id || item.actor || "", verb = String(item.metadata.verb || ""), noun = String(item.metadata.noun || "");
    const keys = [
      ...(item.groupKey ? [`same:${item.groupKey}:${item.signal}:${who}:${item.read}`] : []),
      ...(who && verb && noun ? [`many:${who}:${verb}:${noun}:${item.projectId || ""}:${item.read}`] : []),
    ];
    const near = (stack?: NotificationItem[]) => stack && new Date(stack[stack.length - 1].createdAt).getTime() - new Date(item.createdAt).getTime() < 6 * 3_600_000 ? stack : null;
    const open = item.requiresAction && !item.acknowledgedAt;
    const home = open ? null : keys.map((key) => near(latest.get(key))).find(Boolean) || null;
    if (home) home.push(item); else stacks.push([item]);
    if (!open) for (const key of keys) latest.set(key, home || stacks[stacks.length - 1]);
  }
  return stacks.map((stack) => {
    const [top, ...older] = stack;
    if (!older.length) return top;
    const subjects = new Set(stack.map((item) => item.subject));
    const title = subjects.size > 1 ? stackedTitle(top.person?.name || top.actor || null, String(top.metadata.verb || "") || null, String(top.metadata.noun || "") || null, subjects.size) : null;
    return { ...top, ...(title ? { title, subject: null, quote: null, message: [...subjects].filter(Boolean).slice(0, 3).join(", ") || null } : {}),
      stack: older.map((item) => ({ id: item.id, message: item.subject || item.quote || item.message || null, createdAt: new Date(item.createdAt).toISOString() })) };
  });
}

/** "3 need you · 5 messages · 12 updates" */
function digestMessage(digest: { groups: Partial<Record<NotificationGroup, number>> }, cadence: string) {
  const { needs = 0, messages = 0, following = 0, studio = 0, system = 0 } = digest.groups, updates = following + studio + system;
  const parts = [needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "", messages ? `${messages} message${messages === 1 ? "" : "s"}` : "", updates ? `${updates} update${updates === 1 ? "" : "s"}` : ""];
  return { total: needs + messages + updates, title: cadence === "weekly" ? "Your week" : "Your day", message: parts.filter(Boolean).join(" · ") };
}

export function createNotificationService(deps: {
  prisma: any;
  events?: any;
  logger?: any;
  publishSummaryInvalidation?: (userId: string | null) => void | Promise<void>;
}) {
  const repository = createNotificationRepository(deps.prisma);
  const subscriptions = createSubscriptionService(deps.prisma);
  const detailsFor = createNotificationDetails(deps.prisma);
  const summaryCache = new BoundedCache<string, any>({
    maxEntries: Math.max(64, Number(process.env.CLUSTER_NOTIFICATION_SUMMARY_CACHE_ENTRIES || 2_000)),
    maxWeight: Math.max(2 * 1024 * 1024, Number(process.env.CLUSTER_NOTIFICATION_SUMMARY_CACHE_BYTES || 8 * 1024 * 1024)),
    weightOf: (value) => {
      try { return Buffer.byteLength(JSON.stringify(value), "utf8"); }
      catch { return 512; }
    },
  });
  const liveSubscribers = new Map<string, Set<(item: any) => void>>();
  let visibilityFilter: ((userId: string, items: any[]) => Promise<any[]>) | null = null;
  const externalDeliveryHandlers = new Set<(record: any) => Promise<unknown> | unknown>();

  const summaryCacheKey = (userId: string, visibilityBypass = false) => `${String(userId)}:${visibilityBypass ? "aggregate" : "visible"}`;

  function invalidateSummaryCache(userId?: string | null, publish = true) {
    if (userId) summaryCache.deleteWhere((key) => String(key).startsWith(`${userId}:`));
    else summaryCache.clear();
    if (publish && deps.publishSummaryInvalidation) runNotificationSideEffect(
      () => deps.publishSummaryInvalidation!(userId || null),
      (error) => deps.logger?.warn?.(error, "notification summary invalidation broadcast failed"),
    );
  }

  async function filterVisible(userId: string, items: any[], retryOnFailure = false) {
    if (!items.length || !visibilityFilter) return items;
    try {
      return await visibilityFilter(String(userId), items);
    } catch (error) {
      deps.logger?.warn?.(error, "notification visibility filter failed closed");
      // Reads must fail closed. Durable delivery must ALSO fail closed, but
      // propagate the failure so the outbox retries instead of marking the
      // recipient permanently muted during a temporary ACL outage.
      if (retryOnFailure) throw error;
      return [];
    }
  }

  function summaryFromRecords(records: any[], now = new Date()) {
    const groups: Partial<Record<NotificationGroup, number>> = {};
    let unread = 0;
    let snoozed = 0;
    let critical = 0;
    let high = 0;
    let requiresAction = 0;
    let unacknowledged = 0;
    for (const item of records) {
      const snoozedNow = item.snoozedUntil && new Date(item.snoozedUntil).getTime() > now.getTime();
      if (snoozedNow) snoozed += 1;
      if (!snoozedNow && item.requiresAction && !item.acknowledgedAt) unacknowledged += 1;
      const activeUnread = !item.readAt && !snoozedNow;
      if (activeUnread) {
        unread += 1;
        groups[groupOf(item)] = (groups[groupOf(item)] || 0) + 1;
        if (item.priority === "critical") critical += 1;
        if (item.priority === "high") high += 1;
        if (item.requiresAction) requiresAction += 1;
      }
    }
    return { total: records.length, unread, snoozed, critical, high, requiresAction, unacknowledged, groups };
  }

  function digestFromRecords(records: any[], since: Date) {
    const groups: Partial<Record<NotificationGroup, number>> = {};
    const grouped = new Map<string, { category: string; priority: string; _count: { _all: number } }>();
    for (const item of records) {
      const category = String(item.category || "activity");
      const priority = String(item.priority || "normal");
      const key = `${category}:${priority}`;
      const row = grouped.get(key) || { category, priority, _count: { _all: 0 } };
      row._count._all += 1;
      grouped.set(key, row);
      groups[groupOf(item)] = (groups[groupOf(item)] || 0) + 1;
    }
    const top = records.filter((item) => ["critical", "high"].includes(String(item.priority || ""))).slice(0, 8);
    return { since: since.toISOString(), rows: [...grouped.values()], groups, top };
  }

  async function visibleIds(userId: string, ids: string[]) {
    if (!ids?.length) return [];
    const records = await repository.recordsByIds(userId, ids);
    return (await filterVisible(userId, records)).map((record: any) => String(record.id));
  }

  /** What each row shows and offers now. Requests already answered elsewhere are closed here. */
  async function describe(userId: string, rows: any[]) {
    const details = rows.length ? await detailsFor(userId, rows).catch((error) => { deps.logger?.warn?.(error, "notification details unavailable"); return new Map<string, NotificationDetail>(); }) : new Map<string, NotificationDetail>();
    const settled = rows.filter((row) => details.get(String(row.id))?.settled);
    if (settled.length) {
      await repository.settle(userId, settled.map((row) => String(row.id)));
      invalidateSummaryCache(userId);
      const now = new Date();
      for (const row of settled) { row.acknowledgedAt = now; row.readAt ??= now; }
    }
    return rows.map((row) => serialize(row, details.get(String(row.id))));
  }

  async function publishLive(record: any) {
    const userId = String(record?.userId || "");
    const listeners = liveSubscribers.get(userId);
    if (!listeners?.size) return;
    const visible = await filterVisible(userId, [record]);
    if (!visible.length) return;
    const [item] = await describe(userId, visible);
    for (const listener of [...listeners]) {
      try { listener(item); } catch (error) { deps.logger?.warn?.(error, "notification live subscriber failed"); }
    }
  }

  /** Out to every screen, phone and channel. The policy on the row already says which of them may interrupt. */
  async function send(record: any) {
    invalidateSummaryCache(String(record.userId));
    await publishLive(record);
    if (!externalDeliveryHandlers.size) return;
    const [item] = await describe(String(record.userId), [record]);
    for (const handler of externalDeliveryHandlers) {
      try { await handler({ ...record, metadata: parseObject(record.metadata), quote: item.quote, actions: item.actions, group: item.group }); }
      catch (error) { deps.logger?.warn?.(error, "notification external delivery enqueue failed"); }
    }
  }

  /** Rows other parts of Cluster write themselves get the same treatment as the rest: settings, pop-up, phone, Discord. */
  async function announce(row: any) {
    const now = new Date(), metadata = parseObject(row.metadata);
    const group = notificationGroupFor(row);
    const user = await repository.recipient(String(row.userId));
    const policy = evaluateNotificationPolicy(user, { ...row, group }, now);
    const claimed = await repository.claim(row.id, { announcedAt: null }, {
      announcedAt: now, audience: group,
      metadata: JSON.stringify({ ...metadata, notificationPolicy: { popup: policy.popup, phone: policy.phone } }),
      ...(policy.show ? {} : { dismissedAt: now, readAt: now }),
    });
    if (claimed && policy.show) await send(claimed);
    return Boolean(claimed);
  }

  /** A snooze that has run out comes back as new, at the top, and pops up: they asked for it. */
  async function returnFromSnooze(row: any) {
    const now = new Date(), metadata = parseObject(row.metadata);
    const user = await repository.recipient(String(row.userId));
    const policy = evaluateNotificationPolicy(user, { ...row, group: groupOf(row) }, now);
    const claimed = await repository.claim(row.id, { snoozedUntil: row.snoozedUntil }, {
      snoozedUntil: null, readAt: null, createdAt: now,
      metadata: JSON.stringify({ ...metadata, reminderOf: metadata.reminderOf || row.createdAt, notificationPolicy: { popup: !policy.held, phone: !policy.held } }),
    });
    if (claimed) await send(claimed);
    return Boolean(claimed);
  }

  let announcing: Promise<number> | null = null;
  function announceWaiting(now = new Date()) {
    return announcing ??= (async () => {
      const { fresh, returning } = await repository.waiting(now);
      let sent = 0;
      for (const [rows, act] of [[fresh, announce], [returning, returnFromSnooze]] as const) for (const row of rows) {
        try { if (await act(row)) sent += 1; } catch (error) { deps.logger?.warn?.(error, "notification announcement failed; it will be retried"); }
      }
      return sent;
    })().finally(() => { announcing = null; });
  }

  /** The same event reads differently to different people: a mention for one is just a comment for the next. */
  function forRecipient(classification: ReturnType<typeof classifyNotificationEvent>, event: any, metadata: Record<string, any>, userId: string) {
    const mentioned = Array.isArray(metadata.mentionedUserIds) ? metadata.mentionedUserIds.map(String) : [];
    if (classification.signal === "mention" && mentioned.length && !mentioned.includes(userId)) return { ...classification, signal: "comment" as const, category: "activity" as const, priority: "normal" as const, requiresAction: false };
    if (event.type === "work_assignment_changed" && String(metadata.assigneeId || "") !== userId) return { ...classification, signal: "activity" as const, priority: "normal" as const, requiresAction: false };
    // Someone else changing your sign-in is worth interrupting for; doing it yourself isn't.
    if (event.type === "security" && String(event.userId || event.user?.id || userId) !== userId) return { ...classification, priority: "critical" as const };
    return classification;
  }

  async function materialize(event: any, options: { historical?: boolean } = {}) {
    if (!event?.id) return { count: 0, muted: 0 };
    const classification = classifyNotificationEvent(event);
    const metadata = parseObject(event.metadata);
    const resource = resourceAddressForNotification(event, metadata);
    const actorId = String(event.userId || event.user?.id || "");
    // "That's done" closes the request it was about, whether or not it's worth a notification of its own.
    if (metadata.notificationSignal === "resolved" && Array.isArray(metadata.userIds)) for (const userId of metadata.userIds) {
      if ((await repository.settleGroup(String(userId), classification.groupKey)).count) invalidateSummaryCache(String(userId));
    }
    const watchScope = notificationWatchScope({ signal: classification.signal, entityType: event.entityType });
    const watcherIds: string[] = resource ? await subscriptions.recipientIds(resource, watchScope, { excludeUserIds: [actorId].filter(Boolean) }) : [];
    if (!notificationWorthSending(event) && !watcherIds.length) return { count: 0, muted: 0 };
    const addressed = await repository.recipientUsersForActivity({ ...event, metadata });
    const addressedIds = new Set(addressed.map((user: any) => String(user.id)));
    const following = watcherIds.filter((id) => !addressedIds.has(id));
    const recipients = following.length ? [...addressed, ...await repository.recipientUsersForActivity({ id: event.id, metadata: { userIds: following } })] : addressed;
    if (!recipients.length) return { count: 0, muted: 0 };
    const subject = await notificationSubject(deps.prisma, event, resource);

    let delivered = 0;
    let muted = 0;
    // Nobody needs telling about what they just did themselves. Reminders and results of their own work still come.
    const selfId = OWN_ACTION_SIGNALS.has(classification.signal) ? actorId : "";
    for (const recipient of recipients) {
      if (recipient.id === selfId) continue;
      const canReceive = (await filterVisible(recipient.id, [{
        userId: recipient.id,
        activityEventId: event.id,
        projectId: event.projectId ?? event.project?.id ?? null,
        boardId: event.boardId ?? null,
        cardId: event.cardId ?? null,
        entityType: String(event.entityType || "activity"),
        entityId: event.entityId ?? null,
      }], true)).length > 0;
      if (!canReceive) { muted += 1; continue; }
      const personal = forRecipient(classification, event, metadata, String(recipient.id));
      // Filled in after the fact: there to look up, not to ask for anything now.
      if (options.historical) personal.requiresAction = false;
      const projectId = event.projectId ?? event.project?.id ?? null;
      const group = notificationGroupFor({ ...personal, entityType: event.entityType }, addressedIds.has(String(recipient.id)) ? null : "following");
      const policy = evaluateNotificationPolicy(recipient, { ...personal, group, projectId }, event.createdAt instanceof Date ? event.createdAt : new Date(event.createdAt || Date.now()));
      if (!policy.show) { muted += 1; continue; }
      const words = notificationWords(event, { recipientId: String(recipient.id), signal: personal.signal, subject });
      const result = await repository.deliver({
        activityEventId: event.id,
        ...personal,
        audience: group,
        title: words.title,
        message: words.message ? words.message.slice(0, 4_000) : null,
        projectId,
        projectLabel: event.project?.name ?? null,
        boardId: event.boardId ?? null,
        cardId: event.cardId ?? null,
        entityType: String(event.entityType || "activity"),
        entityId: event.entityId ?? null,
        resourceKind: resource?.kind ?? null,
        resourceId: resource?.id ?? null,
        resourceProjectId: resource?.projectId ?? null,
        actorLabel: event.user?.displayName || event.user?.username || metadata.actorName || null,
        metadata: {
          ...metadata,
          ...(words.subject ? { subject: words.subject } : {}), ...(words.verb ? { verb: words.verb } : {}), ...(words.noun ? { noun: words.noun } : {}),
          ...(actorId ? { actorId } : {}),
          ...(watcherIds.includes(String(recipient.id)) ? { following: true } : {}),
          notificationPolicy: { popup: policy.popup && !options.historical, phone: policy.phone && !options.historical },
        },
        createdAt: event.createdAt,
        readAt: options.historical ? (event.createdAt || new Date()) : null,
      }, [recipient.id]);
      delivered += result.count || 0;
      if (result.count) invalidateSummaryCache(recipient.id);
      if (!options.historical) for (const record of result.records || []) await send(record);
    }
    return { count: delivered, muted };
  }

  async function loadSummary(userId: string, visibilityBypass = false) {
    return summaryCache.getOrLoad(summaryCacheKey(userId, visibilityBypass), { ttlMs: 15_000 }, async () =>
      visibilityBypass
        ? repository.summary(userId)
        : summaryFromRecords(await filterVisible(userId, await repository.summaryRecords(userId)))
    );
  }

  /** One page of rows this person may still see, newest first. */
  async function visiblePage(userId: string, options: any) {
    const limit = Math.max(1, Number(options.limit || 50));
    const batchLimit = Math.min(250, Math.max(50, limit * 3));
    let cursor = options.cursor || null;
    const visibleRecords: any[] = [];
    for (let pass = 0; pass < 100 && visibleRecords.length <= limit; pass += 1) {
      const raw = await repository.list(userId, { ...options, limit: batchLimit, cursor });
      const rawHasMore = raw.length > batchLimit;
      const rawItems = rawHasMore ? raw.slice(0, batchLimit) : raw;
      visibleRecords.push(...await filterVisible(userId, rawItems));
      if (!rawHasMore || !rawItems.length) break;
      const last = rawItems[rawItems.length - 1];
      cursor = { at: last.createdAt instanceof Date ? last.createdAt : new Date(last.createdAt), id: String(last.id) };
    }
    return buildCursorPage(visibleRecords, limit, "createdAt");
  }

  if (deps.events) {
    deps.events.subscribe(CLUSTER_DOMAIN_EVENTS.activityRecorded.type, "notifications.materialize-activity", async (domainEvent: any) => {
      try {
        await materialize(domainEvent.payload);
      } catch (error) {
        deps.logger?.warn?.(error, "notification inbox materialization failed; durable delivery will retry");
        // Do not acknowledge the durable outbox on a partial/failed projection.
        // repository.deliver is event/recipient-idempotent, so replay fills in
        // recipients that were missed without duplicating previous deliveries.
        throw error;
      }
    });
  }

  return {
    async initialize() {
      const recent = await repository.backfillRecent(750).catch(() => []);
      let delivered = 0;
      let muted = 0;
      for (const event of [...recent].reverse()) {
        try {
          const result = await materialize(event, { historical: true });
          delivered += Number(result.count || 0);
          muted += Number(result.muted || 0);
        } catch (error) { deps.logger?.warn?.(error, "notification inbox backfill item failed"); }
      }
      return { scanned: recent.length, delivered, muted };
    },
    materialize,
    setVisibilityFilter(filter: ((userId: string, items: any[]) => Promise<any[]>) | null) { visibilityFilter = filter; },
    setSubscriptionAuthorization(authorizer: Parameters<typeof subscriptions.setRecipientAuthorizer>[0]) { subscriptions.setRecipientAuthorizer(authorizer); },
    /** Discord, phone pushes: each runs after a notification lands in someone's inbox. */
    addExternalDeliveryHandler(handler: (record: any) => Promise<unknown> | unknown) { externalDeliveryHandlers.add(handler); return () => externalDeliveryHandlers.delete(handler); },
    /** Announce a row just written, without waiting for the next sweep. */
    publishRecord(record: any) {
      if (record) runNotificationSideEffect(
        () => announce(record),
        (error) => deps.logger?.warn?.(error, "notification announcement failed; the next sweep will retry"),
      );
    },
    publishRecords(records: any[]) { for (const record of records || []) this.publishRecord(record); },
    announceWaiting,
    /** Keeps announcing until the returned function is called. */
    startAnnouncing() {
      const timer = setInterval(() => { void announceWaiting().catch((error) => deps.logger?.warn?.(error, "notification sweep failed")); }, ANNOUNCE_INTERVAL_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    },
    subscribe(userId: string, listener: (item: any) => void) {
      const key = String(userId);
      const listeners = liveSubscribers.get(key) || new Set<(item: any) => void>();
      listeners.add(listener);
      liveSubscribers.set(key, listeners);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) liveSubscribers.delete(key);
      };
    },
    liveSubscriberCount() { return [...liveSubscribers.values()].reduce((sum, listeners) => sum + listeners.size, 0); },
    async list(userId: string, options: any) {
      const page = await visiblePage(userId, options);
      return { ...page, items: await describe(userId, page.items), summary: await loadSummary(userId, Boolean(options.visibilityBypass)) };
    },
    /** The list the way this person likes it: sorted into sections, with repeats folded together. */
    async feed(user: any, options: { filter: NotificationFeedFilter; query?: string; limit: number; cursor?: any; timeZone?: string; visibilityBypass?: boolean }): Promise<NotificationFeed> {
      const userId = String(user.id), preferences = parseObject(user.preferences), layout = notificationLayout(preferences), now = new Date();
      const zone = safeZone(options.timeZone || user.workingPattern?.timezone || "UTC");
      const needsFirst = layout.order === "needs" && options.filter === "all" && !options.query;
      const page = await visiblePage(userId, {
        limit: options.limit, cursor: options.cursor, query: options.query, includeRead: options.filter !== "unread",
        onlySnoozed: options.filter === "snoozed", exceptNeeding: needsFirst,
        ...(["all", "unread", "snoozed"].includes(options.filter) ? {} : { groups: [options.filter] }),
      });
      const waiting = needsFirst && !options.cursor ? await describe(userId, await filterVisible(userId, await repository.needing(userId))) : [];
      const needs = waiting.filter((item) => item.requiresAction ? !item.acknowledgedAt : !item.read);
      // Settled while loading: it belongs with the rest now, where its date puts it.
      const rest = [...waiting.filter((item) => !needs.includes(item)), ...await describe(userId, page.items)].sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
      const sections: NotificationFeed["sections"] = needs.length ? [{ key: "needs", label: "Needs you", items: needs }] : [];
      for (const item of rest) {
        const label = layout.order === "project" ? item.projectName || "Studio" : dayOf(new Date(item.createdAt), zone, now);
        const key = layout.order === "project" ? `project:${item.projectId || ""}` : `day:${label}`;
        const section = sections.find((entry) => entry.key === key);
        if (section) section.items.push(item); else sections.push({ key, label, items: [item] });
      }
      return {
        ok: true, layout, pausedUntil: notificationsPausedUntil(preferences, now),
        sections: sections.map((section) => section.key === "needs" ? section : { ...section, items: stackItems(section.items) }),
        nextCursor: page.nextCursor || null, summary: await loadSummary(userId, Boolean(options.visibilityBypass)),
      };
    },
    async summary(userId: string, options: { visibilityBypass?: boolean } = {}) {
      return loadSummary(userId, Boolean(options.visibilityBypass));
    },
    async digest(userId: string, hours: number) {
      const since = new Date(Date.now() - Math.min(Math.max(hours, 1), 24 * 30) * 60 * 60 * 1000);
      const digest = digestFromRecords(await filterVisible(userId, await repository.digestRecords(userId, since)), since);
      return { ...digest, top: digest.top.map((item) => serialize(item)) };
    },
    async digestStatus(userId: string) {
      const latest = await repository.latestDigestDelivery(userId);
      return latest ? { cadence: latest.cadence, periodKey: latest.periodKey, deliveredAt: latest.deliveredAt, scheduledFor: latest.scheduledFor } : null;
    },
    async scheduleDueDigests(enqueue: (input: any) => Promise<any>, now = new Date()) {
      const batchSize = 500;
      let afterId: string | null = null;
      let scanned = 0;
      let due = 0;
      let enqueued = 0;
      for (;;) {
        const users = await repository.digestUsers(batchSize, afterId);
        if (!users.length) break;
        scanned += users.length;
        for (const user of users) {
          const slot = notificationDigestSlot(user, now);
          if (!slot) continue;
          due += 1;
          const claim = await repository.claimDigestDelivery(user.id, slot);
          if (!claim.record || claim.record.deliveredAt) continue;
          await enqueue({
            type: "notifications.digest-deliver",
            payload: { deliveryId: claim.record.id },
            dedupeKey: `notifications:digest:${user.id}:${slot.cadence}:${slot.periodKey}`,
            maxAttempts: 5,
            priority: -5,
            createdById: user.id,
          });
          enqueued += 1;
        }
        afterId = users[users.length - 1]?.id || null;
        if (users.length < batchSize || !afterId) break;
      }
      return { scanned, due, enqueued };
    },
    async deliverScheduledDigest(deliveryId: string, now = new Date()) {
      const delivery = await repository.digestDelivery(deliveryId);
      if (!delivery) return { delivered: false, reason: "missing" };
      if (delivery.deliveredAt) return { delivered: false, reason: "already-delivered", deliveredAt: delivery.deliveredAt };
      const user = delivery.user;
      const slot = notificationDigestSlot(user, now);
      if (!slot || slot.cadence !== delivery.cadence || slot.periodKey !== delivery.periodKey) {
        return { delivered: false, reason: "not-due" };
      }
      const digestRecords = await filterVisible(user.id, await repository.digestRecords(user.id, delivery.periodStart));
      const digest = digestFromRecords(digestRecords, delivery.periodStart);
      const summary = digestMessage(digest, delivery.cadence);
      let notificationInboxItemId: string | null = null;
      if (summary.total > 0) {
        const record = await repository.createDigestInboxItem({
          userId: user.id,
          category: "system",
          audience: "system",
          announcedAt: now,
          priority: digest.top?.some((item: any) => item.priority === "critical") ? "high" : "normal",
          title: summary.title,
          message: summary.message,
          entityType: "notification_digest",
          entityId: delivery.id,
          actorLabel: "Cluster",
          groupKey: `notification-digest:${delivery.cadence}`,
          tool: "system",
          signal: "digest",
          requiresAction: false,
          escalationLevel: 0,
          metadata: JSON.stringify({ notificationDigest: true, cadence: delivery.cadence, periodKey: delivery.periodKey, periodStart: delivery.periodStart, periodEnd: delivery.periodEnd, rows: digest.rows, topIds: (digest.top || []).map((item: any) => item.id) }),
          createdAt: now,
        });
        notificationInboxItemId = record.id;
        invalidateSummaryCache(user.id);
        await publishLive(record);
      }
      await repository.completeDigestDelivery(delivery.id, { deliveredAt: now, notificationInboxItemId, summaryJson: JSON.stringify({ ...summary, rows: digest.rows, topIds: (digest.top || []).map((item: any) => item.id) }) });
      return { delivered: true, notificationInboxItemId, total: summary.total, cadence: delivery.cadence, periodKey: delivery.periodKey };
    },
    async escalateActionRequired(now = new Date()) {
      const batchSize = 500;
      let cursor: { createdAt: Date; id: string } | null = null;
      let scanned = 0;
      let escalated = 0;
      for (;;) {
        const candidates = await repository.escalationCandidates(now, batchSize, cursor);
        if (!candidates.length) break;
        scanned += candidates.length;
        const byUser = new Map<string, any[]>();
        for (const item of candidates) byUser.set(String(item.userId), [...(byUser.get(String(item.userId)) || []), item]);
        for (const [userId, items] of byUser) {
          const visible = await filterVisible(userId, items);
          await describe(userId, visible); // Closes whatever has been answered since.
          for (const item of visible) {
            const level = notificationEscalationLevel(item, now), previous = Number(item.escalationLevel || 0);
            if (level <= previous) continue;
            const priority = notificationEscalationPriority(level, item.priority);
            const policy = evaluateNotificationPolicy(item.user, { ...item, group: "needs", priority }, now);
            const record = await repository.updateEscalation(userId, item.id, {
              level, priority, escalatedAt: now,
              metadata: { ...parseObject(item.metadata), notificationEscalation: { level, escalatedAt: now.toISOString(), previousLevel: previous }, notificationPolicy: { popup: policy.popup, phone: policy.phone } },
            });
            if (!record) continue;
            await send(record);
            escalated += 1;
          }
        }
        const last = candidates[candidates.length - 1];
        cursor = last ? { createdAt: last.createdAt, id: last.id } : null;
        if (candidates.length < batchSize || !cursor) break;
      }
      return { scanned, escalated };
    },
    async pruneLifecycle(now = new Date()) {
      const result = await repository.pruneLifecycle(now, NOTIFICATION_RETENTION);
      if (result) invalidateSummaryCache(null);
      return result;
    },
    async markRead(userId: string, ids: string[], read = true) {
      const result = await repository.markRead(userId, await visibleIds(userId, ids), read);
      if (result?.count) invalidateSummaryCache(userId);
      return result;
    },
    async acknowledge(userId: string, ids: string[], acknowledged = true) {
      const authorizedIds = await visibleIds(userId, ids);
      const result = await repository.acknowledge(userId, authorizedIds, acknowledged);
      const records = await filterVisible(userId, await repository.recordsByIds(userId, authorizedIds));
      if (result?.count) invalidateSummaryCache(userId);
      for (const record of records) await publishLive(record);
      return result;
    },
    async dismiss(userId: string, ids: string[]) {
      const result = await repository.dismiss(userId, await visibleIds(userId, ids));
      if (result?.count) invalidateSummaryCache(userId);
      return result;
    },
    async restoreDismissed(userId: string, ids?: string[]) {
      const records = await repository.dismissedRecords(userId, ids);
      const authorizedIds = (await filterVisible(userId, records)).map((record: any) => String(record.id));
      if (!authorizedIds.length) return { count: 0 };
      const result = await repository.restoreDismissed(userId, authorizedIds);
      if (result?.count) invalidateSummaryCache(userId);
      return result;
    },
    async snooze(userId: string, ids: string[], until: Date | null) {
      const result = await repository.snooze(userId, await visibleIds(userId, ids), until);
      if (result?.count) invalidateSummaryCache(userId);
      return result;
    },
    invalidateSummary(userId?: string | null) { invalidateSummaryCache(userId, false); },
    summaryCacheSnapshot() { return { entries: summaryCache.size, pending: summaryCache.pending }; },
  };
}
