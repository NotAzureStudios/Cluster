import {
  CLUSTER_NOTIFICATION_CATEGORIES,
  CLUSTER_NOTIFICATION_PRIORITIES,
  CLUSTER_NOTIFICATION_SIGNALS,
  CLUSTER_NOTIFICATION_TOOLS,
  clusterResourceAddressFromEntity,
  clusterResourceKindFromEntityType,
  type ClusterResourceAddress,
  type NotificationCategory,
  type NotificationPriority,
  type NotificationSignal,
  type NotificationTool,
} from "@cluster/shared";

export function parseObject(value: unknown): Record<string, any> {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function stringValue(value: unknown) {
  const text = String(value || "").trim();
  return text || null;
}

export function enumValue<T extends string>(values: readonly T[], value: unknown): T | null {
  const text = String(value || "").trim() as T;
  return values.includes(text) ? text : null;
}

export function resourceAddressForNotification(event: any, metadataValue?: unknown): ClusterResourceAddress | null {
  const meta = parseObject(metadataValue ?? event?.metadata);
  const source = parseObject(meta.source);
  const entityKind = String(source.kind || meta.sourceKind || event?.entityType || "").trim().toLowerCase();
  const sourceKind = clusterResourceKindFromEntityType(entityKind);
  const projectId = stringValue(source.projectId || meta.projectId || event?.projectId || event?.project?.id);
  const entityId = stringValue(source.id || meta.sourceId || event?.entityId || event?.cardId);
  // A child record ID is NOT interchangeable with its parent's ID. Only
  // promote child notifications to a parent resource when an explicit parent
  // identifier was supplied by the event producer.
  const parentKind = entityKind === "review_comment" || entityKind === "review_version" ? "review_asset"
    : entityKind === "build_artifact" ? "build"
    : entityKind === "release_note" ? "release" : null;
  if (parentKind) {
    const parentId = parentKind === "review_asset" ? stringValue(meta.reviewAssetId || meta.assetId)
      : parentKind === "build" ? stringValue(meta.buildId)
      : stringValue(meta.releaseId);
    return parentId ? clusterResourceAddressFromEntity({ entityType: parentKind, entityId: parentId, projectId }) : null;
  }
  if (sourceKind === "review_asset") {
    const reviewId = stringValue(meta.reviewAssetId || meta.assetId || entityId);
    return reviewId ? clusterResourceAddressFromEntity({ entityType: "review_asset", entityId: reviewId, projectId }) : null;
  }
  return clusterResourceAddressFromEntity({
    entityType: sourceKind || source.kind || meta.sourceKind || event?.entityType,
    entityId: entityId || stringValue(event?.cardId),
    projectId,
  });
}

/** What happened, in Cluster's own words. Messages and metadata hold what people wrote, so a card
 *  called "critical crash" must never make its notification look like one. */
const eventText = (event: any) => `${event.type || ""} ${event.entityType || ""} ${event.title || ""}`.toLowerCase();

function toolFor(event: any, meta: Record<string, any>, text: string): NotificationTool {
  const explicit = enumValue(CLUSTER_NOTIFICATION_TOOLS, meta.notificationTool || meta.tool);
  if (explicit) return explicit;
  const kind = String(parseObject(meta.source).kind || meta.sourceKind || event.entityType || "").toLowerCase();
  if (/review_asset|review_comment|review_round|review_session|version_family|video/.test(kind)) return "review";
  if (/build|release|deploy|git|commit|merge|pull_request/.test(kind)) return "builds";
  if (/qa|test/.test(kind)) return "qa";
  if (/ticket|portal_request/.test(kind)) return "tickets";
  if (/whiteboard/.test(kind)) return "whiteboards";
  if (/board|card/.test(kind)) return "boards";
  if (/schedule/.test(kind)) return "scheduler";
  if (/calendar/.test(kind)) return "calendar";
  if (/timeline|milestone/.test(kind)) return "timeline";
  if (/library|file|asset/.test(kind)) return "library";
  if (/user|person|team|profile|onboarding/.test(kind)) return "people";
  if (/automation|webhook|integration|job/.test(kind) || meta.automationId || meta.automation === true) return "automation";
  if (/security|privacy|backup|session|access/.test(kind) || /security|privacy|backup/.test(text)) return "system";
  return "project";
}

function signalFor(meta: Record<string, any>, text: string): NotificationSignal {
  const given = meta.notificationSignal || meta.signal;
  const explicit = given === "assigned" ? "assignment" : given === "resolved" ? "activity" : enumValue(CLUSTER_NOTIFICATION_SIGNALS, given);
  if (explicit) return explicit;
  if (meta.mention === true || (Array.isArray(meta.mentionedUserIds) && meta.mentionedUserIds.length)) return "mention";
  if (/comment|reply|replied|feedback|annotation|thread update/.test(text)) return "comment";
  if (/failed|failure|error|crash|unavailable/.test(text)) return "failure";
  if (/blocked|blocker/.test(text)) return "blocked";
  if (/approval|approved|rejected|completion submitted/.test(text)) return "approval";
  if (/review requested|review session|review round|needs review|reviewer/.test(text)) return "review";
  if (/new version|version uploaded|version created|superseded|version family/.test(text)) return "version";
  if (/assign/.test(text)) return "assignment";
  if (/overdue|due soon|due date|deadline|reminder/.test(text)) return "due";
  if (/released|release ready|published|deployed/.test(text)) return "release";
  if (/security|privacy|access|session|backup/.test(text)) return "security";
  if (meta.broadcast === true || /announcement/.test(text)) return "announcement";
  return "activity";
}

function categoryFor(signal: NotificationSignal, tool: NotificationTool, event: any, meta: Record<string, any>): NotificationCategory {
  const explicit = enumValue(CLUSTER_NOTIFICATION_CATEGORIES, meta.notificationCategory || meta.category);
  if (explicit) return explicit;
  if (signal === "mention") return "mentions";
  if (signal === "approval" || signal === "review") return "approvals";
  if (tool === "builds" || signal === "release") return "delivery";
  if (tool === "qa") return "qa";
  if (["scheduler", "calendar", "timeline"].includes(tool) || signal === "due") return "schedule";
  if (["tickets", "boards", "whiteboards"].includes(tool) || signal === "assignment" || event.cardId) return "work";
  if (tool === "system" || signal === "security" || signal === "digest") return "system";
  return "activity";
}

/** Red is for the server itself going wrong, or asked for by name; never for a word in it. */
function priorityFor(signal: NotificationSignal, tool: NotificationTool, meta: Record<string, any>): NotificationPriority {
  const explicit = enumValue(CLUSTER_NOTIFICATION_PRIORITIES, meta.notificationPriority);
  if (explicit) return explicit;
  if (signal === "failure" && tool === "system") return "critical";
  if (["failure", "blocked", "approval", "review"].includes(signal)) return "high";
  if (["mention", "assignment", "due", "release", "version", "security"].includes(signal)) return "medium";
  return "normal";
}

function groupKeyFor(event: any, meta: Record<string, any>, tool: NotificationTool, signal: NotificationSignal) {
  const explicit = stringValue(meta.notificationGroupKey || meta.groupKey || meta.threadKey);
  if (explicit) return explicit.slice(0, 240);
  const source = parseObject(meta.source);
  const projectId = stringValue(source.projectId || meta.projectId || event.projectId || event.project?.id) || "workspace";
  const reviewFamily = stringValue(meta.versionFamilyId || meta.reviewSessionId || meta.reviewRoundId || meta.approvalId);
  if (reviewFamily) return `${projectId}:${tool}:${reviewFamily}`.slice(0, 240);
  const entityId = stringValue(source.id || meta.sourceId || event.entityId || event.cardId || event.boardId || event.whiteboardId);
  const entityType = String(source.kind || meta.sourceKind || event.entityType || signal || "activity").toLowerCase();
  return `${projectId}:${tool}:${entityType}:${entityId || signal}`.slice(0, 240);
}

/** Someone has to answer it. A decision that's been made, or a thing that's finished, doesn't. */
function needsAnswer(signal: NotificationSignal, meta: Record<string, any>, text: string) {
  if (typeof meta.requiresAction === "boolean") return meta.requiresAction;
  if (/satisfied|completed|resolved|cancelled|revoked|approved|rejected|declined|decided|updated/.test(text)) return false;
  return ["review", "blocked"].includes(signal) || (signal === "approval" && /request|submitted|needs|pending/.test(text));
}

export function classifyNotificationEvent(event: any) {
  const text = eventText(event);
  const meta = parseObject(event.metadata);
  const tool = toolFor(event, meta, text);
  const signal = signalFor(meta, text);
  const category = categoryFor(signal, tool, event, meta);
  const priority = priorityFor(signal, tool, meta);
  const escalationLevel = Math.max(0, Math.min(3, Number(meta.escalationLevel ?? 0) || 0));
  return { category, priority, tool, signal, requiresAction: needsAnswer(signal, meta, text), escalationLevel, groupKey: groupKeyFor(event, meta, tool, signal) };
}

export function notificationWorthSending(event: any) {
  const meta = parseObject(event.metadata);
  if (meta.notifyInbox === false) return false;
  if (meta.notifyInbox === true || meta.broadcast === true || meta.mention === true || meta.notificationSignal || (Array.isArray(meta.userIds) && meta.userIds.length)) return true;
  const text = eventText(event);
  if (/presence|heartbeat|profile icon|avatar|starter whiteboard created|bound library folder created/.test(text)) return false;
  return /mention|assign|approval|review|version|due|overdue|ticket|card|task|build|qa|release|deployment|git|security|backup|failed|failure|error|blocked|rejected|completed|ready|announcement/.test(text);
}
