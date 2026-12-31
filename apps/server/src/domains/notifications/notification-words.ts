import { parseObject } from "./notification-classify.js";

/** What a notification says: who did what to which thing. "Card commented" becomes
 *  "Casey commented on Raft physics", and the parts are kept so a screen can set the
 *  names in bold and fold "Robin uploaded" three times into one. */
export type NotificationWords = { title: string; message: string | null; subject: string | null; verb: string | null; noun: string | null };

const NOUNS: Record<string, string> = {
  card: "card", ticket: "ticket", board: "board", whiteboard: "whiteboard", project: "project", library: "file", library_item: "file", asset: "file", file: "file",
  timeline: "timeline item", timeline_item: "timeline item", project_control: "record", build: "build", release: "release", qa_plan: "QA plan", qa_session: "QA session",
  source_review: "code review", review_asset: "video", review_comment: "video", calendar_event: "event", portal_request: "ticket", packet: "packet", studio_form: "form",
};
const VERBS = "created|updated|deleted|archived|restored|moved|uploaded|completed|reopened|published|accepted|merged|opened|closed|shared|renamed|started|scheduled|reviewed";
const AUTOMATIC = new RegExp(`^(.{2,60}?) (${VERBS})$`, "i");
const cut = (value: string, length: number) => value.length > length ? `${value.slice(0, length - 1).trimEnd()}…` : value;
const clean = (value: unknown) => String(value ?? "").trim();

/** Where the names of things live, for events that carry only an id. */
const NAMES: Record<string, [model: string, field: string]> = {
  card: ["card", "title"], ticket: ["card", "title"], board: ["board", "name"], whiteboard: ["whiteboard", "name"], project: ["project", "name"],
  library: ["libraryItem", "title"], library_item: ["libraryItem", "title"], source_review: ["sourceReview", "title"], timeline: ["timelineItem", "title"], timeline_item: ["timelineItem", "title"],
  review_asset: ["reviewAsset", "title"], build: ["deliveryBuild", "title"],
};

export async function notificationSubject(prisma: any, event: any, resource: { kind: string; id: string } | null): Promise<string | null> {
  const meta = parseObject(event.metadata), source = parseObject(meta.source);
  if (clean(source.label)) return cut(clean(source.label), 120);
  const kind = String(resource?.kind || source.kind || event.entityType || ""), id = String(resource?.id || source.id || event.entityId || "");
  const place = NAMES[kind];
  // Names are wanted for comments and reviews; other events already carry theirs.
  if (!place || !id || (clean(event.message) && !["review_asset", "source_review"].includes(kind))) return null;
  const row = await prisma[place[0]]?.findUnique?.({ where: { id }, select: { [place[1]]: true } }).catch(() => null);
  return row ? cut(clean(row[place[1]]), 120) || null : null;
}

/** "Raft: Todo → Doing" is Raft, and what happened to it. */
function splitMessage(message: string): [string | null, string | null] {
  if (!message) return [null, null];
  const at = message.search(/: | · /);
  if (at > 0 && at <= 120) return [message.slice(0, at).trim(), message.slice(at).replace(/^(: | · )/, "").trim() || null];
  return message.length <= 120 && !message.includes("\n") ? [message, null] : [null, message];
}

export function notificationWords(event: any, input: { recipientId: string; signal: string; subject: string | null }): NotificationWords {
  const meta = parseObject(event.metadata);
  const who = clean(event.user?.displayName || event.user?.username || meta.actorName);
  const stored = clean(event.title) || "Something changed", message = clean(event.message);
  const kind = String(event.entityType || ""), type = String(event.type || "").toLowerCase();
  const noun = NOUNS[String(parseObject(meta.source).kind || kind)] || NOUNS[kind] || null;
  const plain: NotificationWords = { title: cut(stored, 220), message: message || null, subject: input.subject, verb: null, noun };
  if (!who) return plain;
  if (stored.toLowerCase().startsWith(`${who.toLowerCase()} `)) {
    // Already says who; pick out the rest so repeats can be folded together.
    const said = /^(uploaded|commented on|replied in|suggested an edit in) (.+)$/.exec(stored.slice(who.length + 1));
    return said ? { ...plain, verb: said[1], subject: input.subject || said[2] } : plain;
  }
  const [first, rest] = splitMessage(message);
  const say = (verb: string, subject: string | null, extra: string | null, after = ""): NotificationWords => ({
    title: cut(`${who} ${verb} ${subject || (noun ? `a ${noun}`.replace(/^a ([aeiou])/, "an $1") : "something")}${after}`, 220), message: extra, subject, verb, noun,
  });

  if (type === "work_assignment_changed") {
    const subject = input.subject || first, assignee = clean(meta.assigneeId);
    if (assignee === input.recipientId) return say("assigned you", subject, null);
    if (clean(meta.previousAssigneeId) === input.recipientId) return { ...say(assignee ? "handed" : "took you off", subject, null, assignee ? " to someone else" : "") };
    return say(assignee ? "assigned" : "unassigned", subject, null);
  }
  const decision = /^approval_(approved|rejected)$/.exec(type);
  if (decision) return say(decision[1] === "approved" ? "approved" : "declined", stored.replace(/ (approved|rejected)$/, ""), message || null);
  const mentioned = Array.isArray(meta.mentionedUserIds) && meta.mentionedUserIds.map(String).includes(input.recipientId);
  if (mentioned) return say("mentioned you on", input.subject || first, null);
  if (["comment", "comment_reply", "commented", "replied", "source_review_commented"].includes(type) && !(kind === "portal_request")) {
    const subject = input.subject || first, assigned = clean(meta.assignedUserId || (input.signal === "assignment" ? input.recipientId : "")) === input.recipientId;
    return say(assigned ? "left you a note on" : ["comment_reply", "replied"].includes(type) ? "replied on" : "commented on", subject, kind === "source_review" ? rest : null);
  }
  if (kind === "review_asset" || meta.notificationTool === "review") {
    const subject = input.subject || rest || first;
    const verb = /approved/i.test(stored) ? "approved" : /changes requested/i.test(stored) ? "asked for changes to" : /ready for review|review requested/i.test(stored) ? "asked you to review"
      : /note resolved/i.test(stored) ? "resolved a note on" : /note/i.test(stored) ? "updated a note on" : /uploaded/i.test(stored) ? "uploaded" : "updated";
    return say(verb, subject, null);
  }
  if (kind === "project_review") return say(type === "project_review_approved" ? "approved" : type === "project_review_changes" ? "asked for changes to" : "asked you to review", input.subject, message && !message.includes(input.subject?.split(" · ")[0] || "\u0000") ? message : null);
  if (kind === "source_review") {
    const asked = ["source_review_opened", "source_review_assignments_changed"].includes(type) && Array.isArray(meta.userIds) && meta.userIds.map(String).includes(input.recipientId);
    const verb = asked ? "asked you to review" : type === "source_review_approved" ? "approved" : type === "source_review_changes_requested" ? "asked for changes to" : null;
    if (verb) return say(verb, input.subject, asked ? null : message || null);
  }
  if (kind === "library" && type === "review") {
    const state = clean(meta.reviewState);
    const verb = state === "approved" ? "approved" : state === "changes-requested" ? "asked for changes to" : state === "in-review" ? (clean(meta.reviewerId) === input.recipientId ? "asked you to review" : "sent for review:") : "updated the review of";
    return say(verb, first, null);
  }
  if (kind === "calendar_event" && Array.isArray(meta.userIds) && meta.invited === true) return say("invited you to", message || null, clean(meta.when) || null);
  const match = AUTOMATIC.exec(stored);
  if (match) return say(match[2].toLowerCase(), first || input.subject, first ? rest : message || null);
  const asked = /^(.{2,60}?) requested$/i.exec(stored);
  if (asked) return { ...plain, title: cut(`${who} requested ${asked[1].toLowerCase()}`, 220) };
  return plain;
}

/** One line for several: "Robin uploaded 3 files". */
export function stackedTitle(who: string | null, verb: string | null, noun: string | null, count: number): string | null {
  if (!who || !verb || !noun || / you\b/.test(verb)) return null;
  return `${who} ${verb} ${count} ${noun.replace(/y$/, "ie")}s`;
}
