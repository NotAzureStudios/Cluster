import { CLUSTER_TICKET_DONE } from "@cluster/shared";
import { openText } from "../../core/sealed-text.js";
import { SHARED_WORK_WATCH_ENTITY_KINDS, type NotificationAction } from "@cluster/shared";
import { parseObject } from "./notification-classify.js";

/**
 * What a notification shows and offers right now, read from the things it's
 * about: who did it, what they wrote, and what can be done without opening it.
 * A request someone else already answered comes back as `settled`, so nobody is
 * asked twice. Each action is a request the person's own app sends, so the
 * routes keep deciding who may do what.
 */
export type NotificationDetail = {
  person: { id: string; name: string; avatarUrl: string | null } | null;
  quote: string | null;
  actions: NotificationAction[];
  settled: boolean;
};

const unique = (values: unknown[]) => [...new Set(values.map((value) => String(value || "")).filter(Boolean))];
const short = (value: unknown) => { const text = String(value || "").replace(/\s+/g, " ").trim(); return text ? text.length > 280 ? `${text.slice(0, 279)}…` : text : null; };
const id = encodeURIComponent;

/** Requests that name themselves in the group key: "scoped-grant:<id>". */
const KEYED: Record<string, { model: string; path: (row: any) => string; own: string[] }> = {
  "access-renewal": { model: "studioAccessRenewal", path: (row) => `/api/studio-systems/access-renewals/${id(row.id)}/review`, own: ["requestedById", "subjectUserId"] },
  "scoped-grant": { model: "studioScopedGrantRequest", path: (row) => `/api/studio-systems/scoped-grants/${id(row.id)}/review`, own: ["requestedById", "subjectUserId"] },
  "inventory-approval": { model: "studioInventoryAccessRequest", path: (row) => `/api/admin/inventory/access-requests/${id(row.id)}/review`, own: ["requestedById", "userId"] },
  "package-entitlement": { model: "managedPackageEntitlementRequest", path: (row) => `/api/admin/packages/${id(row.packageId)}/entitlement-requests/${id(row.id)}/review`, own: ["requestedById", "userId"] },
};

export function createNotificationDetails(prisma: any) {
  async function byId(model: string, ids: unknown[], select?: Record<string, boolean>): Promise<Map<string, any>> {
    const wanted = unique(ids);
    if (!wanted.length) return new Map();
    const rows = await prisma[model].findMany({ where: { id: { in: wanted } }, ...(select ? { select } : {}) });
    return new Map(rows.map((row: any) => [String(row.id), row]));
  }

  return async function details(userId: string, rows: any[]): Promise<Map<string, NotificationDetail>> {
    const items = rows.map((row) => {
      const metadata = parseObject(row.metadata), key = String(row.groupKey || ""), at = key.indexOf(":");
      return { row, metadata, open: Boolean(row.requiresAction && !row.acknowledgedAt), keyed: at > 0 && KEYED[key.slice(0, at)] ? { kind: key.slice(0, at), id: key.slice(at + 1) } : null,
        reviewId: String(row.resourceKind === "review_asset" ? row.resourceId : metadata.reviewAssetId || (row.entityType === "review_asset" ? row.entityId : "") || "") };
    });
    const of = (entityType: string) => items.filter((item) => item.row.entityType === entityType);
    const commentsIn = (test: (item: (typeof items)[number]) => boolean) => items.filter((item) => item.metadata.commentId && test(item)).map((item) => item.metadata.commentId);
    const isReview = (item: (typeof items)[number]) => item.row.entityType === "review_comment";
    const isCard = (item: (typeof items)[number]) => item.metadata.cardComment === true;

    const [events, comments, cardComments, reviewComments, chat, tickets, approvals, avatars, videos, files, meetings, resets, incidents, onboarding, channels, sources, decided, forms, projectReviews] = await Promise.all([
      byId("activityEvent", items.map((item) => item.row.activityEventId), { id: true, userId: true }),
      byId("entityComment", commentsIn((item) => !isReview(item) && !isCard(item))),
      byId("cardComment", commentsIn(isCard)),
      byId("reviewComment", items.filter(isReview).map((item) => item.row.entityId)),
      byId("chatMessage", [...of("chat_conversation"), ...of("portal_request")].map((item) => item.metadata.messageId), { id: true, body: true, deletedAt: true }),
      byId("portalRequest", of("portal_request").map((item) => item.row.entityId), { id: true, status: true, requesterUserId: true }),
      byId("clusterPersistenceRecord", items.map((item) => item.metadata.approvalId).filter((value) => value && !String(value).startsWith("avatar:"))),
      byId("avatarAudit", items.map((item) => String(item.metadata.approvalId || "")).filter((value) => value.startsWith("avatar:")).map((value) => value.slice(7)), { id: true, status: true }),
      byId("reviewAsset", items.map((item) => item.reviewId), { id: true, approvalState: true, versionNumber: true, updatedAt: true, reviewerId: true }),
      byId("libraryItem", of("library").map((item) => item.row.entityId), { id: true, reviewState: true, reviewerId: true, revision: true, deletedAt: true }),
      prisma.calendarEvent.findMany({ where: { id: { in: unique(of("calendar_event").map((item) => item.row.entityId)) } }, select: { id: true, status: true, startsAt: true, revision: true, attendeeIds: true, meeting: { select: { rsvpState: true } } } }).then((found: any[]) => new Map<string, any>(found.map((row) => [row.id, row]))),
      byId("passwordResetRequest", of("password_reset_request").map((item) => item.row.entityId), { id: true, status: true }),
      byId("operationsIncident", of("operations_incident").map((item) => item.row.entityId), { id: true, status: true }),
      byId("studioOnboardingAssignment", of("studio_onboarding_assignment").map((item) => item.row.entityId), { id: true, status: true }),
      byId("youTubeChannel", of("youtube_channel").map((item) => item.row.entityId), { id: true, status: true }),
      byId("sourceReview", of("source_review").map((item) => item.row.entityId), { id: true, status: true, projectId: true, createdById: true }),
      prisma.sourceReviewDecision.findMany({ where: { userId, reviewId: { in: unique(of("source_review").map((item) => item.row.entityId)) } }, select: { reviewId: true, updatedAt: true } }).then((found: any[]) => new Map<string, Date>(found.map((row) => [row.reviewId, new Date(row.updatedAt)]))),
      prisma.studioFormSubmission.findMany({ where: { userId, formId: { in: unique(of("studio_form").map((item) => item.row.entityId)) } }, select: { formId: true, submittedAt: true }, orderBy: { submittedAt: "asc" } }).then((found: any[]) => new Map<string, Date>(found.map((row) => [row.formId, new Date(row.submittedAt)]))),
      prisma.projectReview.findMany({ where: { id: { in: unique(of("project_review").map((item) => item.row.entityId)) } }, select: { id: true, status: true, note: true, approverIds: true, decisions: { where: { userId }, select: { id: true } } } }).then((found: any[]) => new Map<string, any>(found.map((row) => [row.id, row]))),
    ]);
    const keyed = new Map<string, Map<string, any>>();
    for (const kind of unique(items.map((item) => item.keyed?.kind))) keyed.set(kind, await byId(KEYED[kind].model, items.filter((item) => item.keyed?.kind === kind).map((item) => item.keyed!.id)));

    const actorOf = (item: (typeof items)[number]) => String(item.metadata.actorId || events.get(String(item.row.activityEventId))?.userId || "");
    const people = await byId("user", items.map(actorOf), { id: true, displayName: true, username: true, avatarUrl: true });

    const result = new Map<string, NotificationDetail>();
    for (const item of items) {
      const { row, metadata, open } = item;
      const actions: NotificationAction[] = [];
      let quote: string | null = null, settled = false;
      const reply = (path: string, body: Record<string, unknown> = {}, extra: Partial<NotificationAction> = {}) =>
        actions.push({ id: "reply", label: "Reply", method: "POST", path, body, input: { field: "body", placeholder: "Reply" }, finishes: true, ...extra });

      if (row.entityType === "chat_conversation") {
        const message = chat.get(String(metadata.messageId));
        quote = !message || metadata.quiet ? short(row.message) : message.deletedAt ? null : short(openText(message.body));
        reply(`/api/chat/conversations/${id(row.entityId)}/messages`, message && !message.deletedAt && !metadata.basic ? { replyToId: message.id } : {});
      } else if (isReview(item)) {
        const comment = reviewComments.get(String(row.entityId));
        quote = short(comment?.body);
        if (comment) reply(`/api/review-assets/${id(comment.reviewAssetId)}/comments`, { locator: parseObject(comment.locator), parentCommentId: comment.threadRootId || comment.id });
        if (comment?.status === "resolved") settled = true;
      } else if (isCard(item)) {
        quote = short(cardComments.get(String(metadata.commentId))?.body);
        if (row.cardId) reply(`/api/cards/${id(row.cardId)}/comments`);
      } else if (metadata.commentId) {
        const comment = comments.get(String(metadata.commentId));
        if (comment && !comment.deletedAt) {
          quote = short(comment.body);
          reply("/api/entity-comments", { entityType: comment.entityType, entityId: comment.entityId, parentCommentId: comment.threadRootId || comment.id });
        }
      } else if (row.entityType === "portal_request") {
        const ticket = tickets.get(String(row.entityId));
        quote = short(openText(chat.get(String(metadata.messageId))?.body || ""));
        if (!ticket || CLUSTER_TICKET_DONE.includes(ticket.status)) settled = true;
        else if (ticket.requesterUserId !== userId) reply(`/api/studio/tickets/${id(ticket.id)}/messages`);
      }

      const approvalId = String(metadata.approvalId || "");
      if (open && approvalId) {
        const status = approvalId.startsWith("avatar:") ? avatars.get(approvalId.slice(7))?.status : approvals.get(approvalId)?.status;
        if (status !== "pending") settled = true;
        else decide(actions, `/api/admin/approvals/${id(approvalId)}/decision`, "note");
      } else if (open && item.keyed) {
        const request = keyed.get(item.keyed.kind)?.get(item.keyed.id), rule = KEYED[item.keyed.kind];
        if (request?.status !== "pending") settled = true;
        // These records keep a reason for every decision; saying it was approved from here is one.
        else if (!rule.own.some((field) => request[field] === userId)) decide(actions, rule.path(request), "reason", { approve: { reason: "Approved from notifications" }, min: 8 });
      } else if (open && item.reviewId && !isReview(item)) {
        const video = videos.get(item.reviewId);
        if (!video) settled = true;
        else if (metadata.approvalState === "changes") settled = video.approvalState !== "changes" || video.versionNumber !== metadata.versionNumber;
        else if (video.approvalState !== "pending") settled = true;
        else if (video.reviewerId === userId) {
          const expected = { expectedVersionNumber: video.versionNumber, expectedUpdatedAt: new Date(video.updatedAt).toISOString() };
          const path = `/api/review-assets/${id(video.id)}/decision`;
          actions.push({ id: "approve", label: "Approve", tone: "primary", method: "POST", path, body: { decision: "approved", ...expected }, finishes: true },
            { id: "changes", label: "Ask for changes", method: "POST", path, body: { decision: "changes", ...expected }, input: { field: "reason", placeholder: "What should change?" }, finishes: true });
        }
      } else if (row.entityType === "library" && metadata.reviewState === "in-review") {
        const file = files.get(String(row.entityId));
        if (!file || file.deletedAt || file.reviewState !== "in-review") settled = true;
        else if (file.reviewerId === userId) {
          const path = `/api/library/${id(file.id)}/review`;
          actions.push({ id: "approve", label: "Approve", tone: "primary", method: "PATCH", path, body: { state: "approved", expectedRevision: file.revision }, finishes: true },
            { id: "changes", label: "Ask for changes", method: "PATCH", path, body: { state: "changes-requested", expectedRevision: file.revision }, input: { field: "note", placeholder: "What should change?" }, finishes: true });
        }
      } else if (row.entityType === "project_review" && open) {
        const review = projectReviews.get(String(row.entityId));
        quote = short(review?.note);
        if (review?.status !== "waiting" || review.decisions.length) settled = true;
        else {
          const path = `/api/project-reviews/${id(review.id)}/decision`;
          actions.push({ id: "approve", label: "Approve", tone: "primary", method: "POST", path, body: { decision: "approved" }, finishes: true },
            { id: "changes", label: "Ask for changes", method: "POST", path, body: { decision: "changes" }, input: { field: "note", placeholder: "What should change?" }, finishes: true });
        }
      } else if (row.entityType === "source_review" && open) {
        const review = sources.get(String(row.entityId));
        if (!review || review.status !== "open" || (decided.get(String(row.entityId)) || 0) > new Date(row.createdAt)) settled = true;
        else if (review.createdById !== userId) {
          const path = `/api/projects/${id(review.projectId)}/source-control/reviews/${id(review.id)}/decision`;
          actions.push({ id: "approve", label: "Approve", tone: "primary", method: "POST", path, body: { decision: "approved" }, finishes: true },
            { id: "changes", label: "Ask for changes", method: "POST", path, body: { decision: "changes_requested" }, input: { field: "comment", placeholder: "What should change?" }, finishes: true });
        }
      } else if (row.entityType === "calendar_event") {
        const event = meetings.get(String(row.entityId));
        const waiting = event?.meeting && event.status === "scheduled" && new Date(event.startsAt) > new Date() && parseObject(event.meeting.rsvpState)[userId] === "pending";
        if (waiting) {
          const path = `/api/calendar/events/${id(event.id)}/rsvp`, expectedRevision = event.revision;
          actions.push({ id: "going", label: "Going", tone: "primary", method: "PATCH", path, body: { status: "accepted", expectedRevision }, finishes: true },
            { id: "maybe", label: "Maybe", method: "PATCH", path, body: { status: "tentative", expectedRevision }, finishes: true },
            { id: "decline", label: "Can't go", method: "PATCH", path, body: { status: "declined", expectedRevision }, finishes: true });
        } else if (open) settled = true;
      } else if (open && row.entityType === "password_reset_request") settled = resets.get(String(row.entityId))?.status !== "pending";
      else if (open && row.entityType === "studio_form") settled = (forms.get(String(row.entityId)) || 0) > new Date(row.createdAt);
      else if (open && row.entityType === "operations_incident") settled = ["resolved", "closed"].includes(incidents.get(String(row.entityId))?.status ?? "resolved");
      else if (open && row.entityType === "studio_onboarding_assignment") settled = onboarding.get(String(row.entityId))?.status !== "active";
      else if (open && row.entityType === "youtube_channel") settled = channels.get(String(row.entityId))?.status === "active";

      const watchKind = String(row.resourceKind || "");
      if (metadata.following === true && row.resourceId && (SHARED_WORK_WATCH_ENTITY_KINDS as readonly string[]).includes(watchKind))
        actions.push({ id: "unfollow", label: "Stop following", menu: true, method: "DELETE", path: `/api/shared-work/watch?entityType=${id(watchKind)}&entityId=${id(row.resourceId)}` });
      if (row.projectId && row.audience !== "needs" && row.audience !== "messages")
        actions.push({ id: "quieter", label: `Only important from ${row.projectLabel || "this project"}`, menu: true, method: "PATCH", path: "/api/me/preferences", body: { preferences: { notificationProjectModes: { [row.projectId]: "important" } } } });

      const person = people.get(actorOf(item));
      result.set(String(row.id), {
        person: person ? { id: person.id, name: person.displayName || person.username, avatarUrl: person.avatarUrl || null } : null,
        quote, actions: settled ? actions.filter((action) => action.menu) : actions, settled: settled && open,
      });
    }
    return result;
  };
}

function decide(actions: NotificationAction[], path: string, field: string, options: { approve?: Record<string, unknown>; min?: number } = {}) {
  actions.push({ id: "approve", label: "Approve", tone: "primary", method: "POST", path, body: { decision: "approved", ...options.approve }, finishes: true },
    { id: "decline", label: "Decline", tone: "danger", method: "POST", path, body: { decision: "rejected" }, input: { field, placeholder: "Why?", ...(options.min ? { min: options.min } : {}) }, finishes: true });
}
