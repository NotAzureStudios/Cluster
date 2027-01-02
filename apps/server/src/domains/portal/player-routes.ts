import { z } from "zod";
import {
  CLUSTER_CONTACT_REASONS, CLUSTER_PORTAL_BUTTON_PAGES, CLUSTER_TICKET_ACTIVE, CLUSTER_TICKET_DONE, CLUSTER_TICKET_KIND_INFO, CLUSTER_TICKET_LIMITS, clusterTicketCode, clusterTicketKind, clusterTicketStatus, normalizeProjectPublicPage, playerPortalForms,
  type ClusterPlayerPortalSettings, type ClusterTicketKind,
} from "@cluster/shared";
import { attachmentsSchema } from "../../core/chunked-attachments.js";
import { signClusterPayload } from "../../core/crypto-service.js";
import type { PublicPictures } from "../../core/public-pictures.js";
import { studioLogoUrl } from "../../core/studio-branding.js";
import { parseStudioJson } from "../access/studio-audience.js";
import type { ChatCore } from "../chat/chat-core.js";
import { formTakesAnswers, serializeStudioForm, serializeStudioFormVersion } from "../studio-systems/studio-form-runtime.js";
import { outsideFile, outsideMessages, outsideStatusLabel } from "./outside-view.js";
import { isStudioAccount, readPortalSettings } from "./portal-boundary.js";
import type { PortalGuard } from "./portal-guard.js";
import { applicationStage, plainText, readDetail, ticketKeyMatches, type TicketService } from "./ticket-service.js";

/**
 * The player portal: no account. Anyone reads the projects the studio shows,
 * the public tickets and the FAQ; a private ticket opens with its number and
 * key. Nothing here says who wrote a public ticket or shows a file.
 */
type Deps = {
  app: any; prisma: any; chat: ChatCore; tickets: TicketService; guard: PortalGuard; pictures: PublicPictures;
  getCurrentUser: (request: any) => Promise<any>;
  readSettings: (force?: boolean) => Promise<any>;
  submitPublicForm: (request: any, reply: any, formKey: string, offered: (form: any) => boolean) => Promise<unknown>;
};
const PAGE = 30;
const numberParam = z.object({ number: z.coerce.number().int().min(1).max(999_999_999) });
const keyText = z.string().trim().max(20).default("");
const proof = { challenge: z.string().max(200).default(""), answer: z.string().max(40).default(""), website: z.string().optional() };
const line = (max: number) => z.string().max(max * 2).transform((value) => plainText(value).replace(/\s*\n\s*/g, " ").slice(0, max));
const email = z.string().trim().toLowerCase().email().max(200).or(z.literal("")).default("");

export const linkTokenHash = (token: string) => signClusterPayload("contact-link", token).digest;

/** What the portal is set to. Before the Join page had its own settings, the open applications stood in for it. */
export async function readPlayerPortal(prisma: any, settings: any): Promise<ClusterPlayerPortalSettings> {
  const player = readPortalSettings(settings).player;
  let saved: any = settings.externalPortal;
  if (typeof saved === "string") { try { saved = JSON.parse(saved); } catch { saved = null; } }
  if (saved?.player?.join) return player;
  const open = (await openForms(prisma)).filter((form) => form.purpose === "application" && form.settings.publicApplication === true);
  return { ...player, join: { ...player.join, enabled: open.length > 0, formId: open[0]?.id || null }, forms: open.slice(1).map((form) => form.id) };
}
/** Why this person can't apply, when the studio only takes people from outside. */
export const createApplicantCheck = ({ prisma, getCurrentUser, readSettings }: Pick<Deps, "prisma" | "getCurrentUser" | "readSettings">) => async (request: any, email: string | null): Promise<string | null> => {
  if (!readPortalSettings(await readSettings()).player.join.outsideOnly) return null;
  if (isStudioAccount(await getCurrentUser(request).catch(() => null))) return "You're already in the studio.";
  // Signed out, but with the email of someone who's in. It doesn't say that there is such a person.
  const people = email ? await prisma.user.findMany({ where: { email: { equals: email, mode: "insensitive" }, archived: false }, select: { accountType: true } }) : [];
  return people.some(isStudioAccount) ? "This email can't be used to apply." : null;
};
async function openForms(prisma: any, ids?: string[]): Promise<Array<{ id: string; key: string; title: string; description: string | null; purpose: string; settings: any; open: boolean; row: any; version: any }>> {
  const rows = await prisma.studioForm.findMany({ where: { status: "active", ...(ids ? { id: { in: ids } } : {}) }, include: { versions: { where: { status: "published" }, orderBy: { version: "desc" }, take: 1 } }, orderBy: { title: "asc" }, take: 200 });
  const full = new Map<string, number>((await prisma.studioFormSubmission.groupBy({ by: ["formId"], where: { formId: { in: rows.map((row: any) => row.id) }, status: { not: "draft" } }, _count: { _all: true } })).map((row: any) => [String(row.formId), Number(row._count._all)]));
  return rows.filter((row: any) => row.versions[0]).map((row: any) => {
    const settings = parseStudioJson(row.versions[0].settingsJson, {}) as any;
    return { id: row.id, key: row.key, title: row.title, description: row.description, purpose: row.purpose, settings, open: formTakesAnswers(settings) && !(settings.maxResponses && (full.get(String(row.id)) || 0) >= settings.maxResponses), row, version: row.versions[0] };
  });
}

export function registerPlayerRoutes({ app, prisma, chat, tickets, guard, pictures, getCurrentUser, readSettings, submitPublicForm }: Deps) {
  const notFound = (reply: any) => reply.code(404).send({ ok: false, code: "NOT_FOUND", error: "Not found." });
  async function portalOn(reply: any) {
    const settings = await readSettings(), player = await readPlayerPortal(prisma, settings);
    if (!player.enabled) { notFound(reply); return null; }
    return { settings, player };
  }
  const refuse = (reply: any, error: string, code = 400) => { reply.code(code).send({ ok: false, error }); return false as const; };
  /** Everything a new submission passes before it's read. */
  async function allowed(request: any, reply: any, body: { challenge: string; answer: string }, contactEmail?: string) {
    if (!guard.solved(body.challenge, body.answer)) return refuse(reply, "The check behind the scenes ran out. Send it again.", 409);
    if (guard.tooMany(request)) return refuse(reply, "That's a lot at once. Try again in a few minutes.", 429);
    if (await guard.blocked(guard.senderHash(request), contactEmail)) return refuse(reply, "This can't be sent from here.", 403);
    return true;
  }

  // ---- Projects ---------------------------------------------------------------------
  const projectSelect = { id: true, name: true, externalName: true, color: true, coverItemId: true, publicPage: true, updatedAt: true, archived: true };
  const media = (id: string | null | undefined) => id ? `/api/portal/public/media/${encodeURIComponent(id)}` : null;
  function projectView(row: any) {
    const page = normalizeProjectPublicPage(row.publicPage);
    return { id: row.id, name: row.externalName || row.name, color: row.color, summary: page.summary, cover: media(page.coverItemId || row.coverItemId), logo: media(page.logoItemId) };
  }
  const publicProjects = (archived = false) => prisma.project.findMany({ where: { isPublic: true, archived }, select: projectSelect, orderBy: archived ? { updatedAt: "desc" } : { name: "asc" }, take: 100 });
  const publicProject = (id: string) => prisma.project.findFirst({ where: { id, isPublic: true, archived: false }, select: projectSelect });
  const newsFor = async (projectId?: string) => (await prisma.studioAnnouncement.findMany({ where: { status: "published", channels: { contains: "player" }, ...(projectId ? { projectId } : {}) }, orderBy: { publishedAt: "desc" }, take: projectId ? 5 : 8, select: { id: true, title: true, body: true, publishedAt: true, projectId: true } }));

  app.get("/api/portal/public/home", async (_request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const { settings, player } = on;
    const [projects, archive, news, forms] = await Promise.all([publicProjects(), publicProjects(true), newsFor(), openForms(prisma, playerPortalForms(player))]);
    const joinForm = forms.find((form) => form.id === player.join.formId), views = projects.map(projectView);
    // A button whose page is off, whose form is closed or whose project is hidden stays away until it's back.
    const buttons = player.buttons.flatMap(({ label, icon, look, color, to, target }) => {
      const form = to === "form" ? forms.find((entry) => entry.id === target && entry.open) : null, project = to === "project" ? views.find((entry: any) => entry.id === target) : null;
      const path = form ? (player.join.enabled && form === joinForm ? "/join" : `/f/${form.key}`) : project ? `/p/${project.id}` : to === "join" ? player.join.enabled && joinForm ? "/join" : null : to === "contact" ? player.contact.enabled ? "/contact" : null : to === "bug" || to === "idea" || to === "support" ? player.types[to] ? `/new/${to}` : null : null;
      const url = to === "link" ? target : null, name = label || form?.title || project?.name || (url ? new URL(url).hostname.replace(/^www\./, "") : CLUSTER_PORTAL_BUTTON_PAGES[to as keyof typeof CLUSTER_PORTAL_BUTTON_PAGES]);
      return path || url ? [{ label: name, icon, look, color, path, url }] : [];
    });
    reply.header("Cache-Control", "no-store");
    return {
      buttons, studioName: String(settings.studioName || settings.workspaceName || "Studio"), studioLogoUrl: studioLogoUrl(settings), tagline: player.tagline, faq: player.faq, news,
      paused: player.paused ? player.pausedMessage || "Tickets are paused right now." : null, types: player.types, requireSupportEmail: player.requireSupportEmail,
      projects: views, featuredProjectId: views.find((project: any) => project.id === player.featuredProjectId)?.id || views[0]?.id || null,
      archive: archive.map((row: any) => ({ ...projectView(row), archivedAt: row.updatedAt })),
      join: player.join.enabled && joinForm ? { open: joinForm.open, title: joinForm.title, cover: media(player.join.coverItemId), intro: player.join.intro } : null,
      forms: player.forms.map((id) => forms.find((form) => form.id === id)).filter((form) => form?.open).map((form) => ({ key: form!.key, title: form!.title, description: form!.description })),
      contact: player.contact.enabled ? { replyTime: player.contact.replyTime, reasons: CLUSTER_CONTACT_REASONS.filter((reason) => player.contact.reasons.find((entry) => entry.key === reason.key)?.enabled) } : null,
    };
  });

  app.get("/api/portal/public/projects/:id", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const { id } = z.object({ id: z.string().max(200) }).parse(request.params), row = await publicProject(id);
    if (!row) return notFound(reply);
    const page = normalizeProjectPublicPage(row.publicPage);
    reply.header("Cache-Control", "no-store");
    return { ...projectView(row), videoUrl: page.videoUrl, screenshots: page.screenshots.map(media), buyUrl: page.buyUrl, buyLabel: page.buyLabel, links: page.links, faq: page.faq, versions: page.versions, platforms: page.platforms, types: page.types, news: await newsFor(row.id), videos: await videosAbout(row.id) };
  });

  /** What's public on the channel about this project: its own videos, and those of projects that are about it. */
  async function videosAbout(projectId: string) {
    const about = await prisma.project.findMany({ where: { aboutProjectId: projectId }, select: { id: true } });
    return prisma.youTubeVideo.findMany({ where: { privacyStatus: "public", projectId: { in: [projectId, ...about.map((row: any) => row.id)] } }, orderBy: { publishedAt: "desc" }, take: 12, select: { videoId: true, title: true, thumbnailUrl: true, publishedAt: true } });
  }

  // Pictures the studio put on the portal, made small and without anything hidden in them.
  app.get("/api/portal/public/media/:id", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const { id } = z.object({ id: z.string().max(200) }).parse(request.params), { w } = z.object({ w: z.coerce.number().int().optional() }).parse(request.query || {});
    const listed = id === on.player.join.coverItemId || (await prisma.project.findMany({ where: { isPublic: true, OR: [{ coverItemId: id }, { publicPage: { contains: id } }] }, select: projectSelect })).some((row: any) => {
      const page = normalizeProjectPublicPage(row.publicPage);
      return row.coverItemId === id || page.coverItemId === id || page.logoItemId === id || page.screenshots.includes(id);
    });
    const picture = listed ? await pictures.read(id, w) : null;
    if (!picture?.body) return notFound(reply);
    reply.header("Content-Type", "image/webp").header("Cache-Control", "public, max-age=86400").header("X-Content-Type-Options", "nosniff");
    return reply.send(picture.body);
  });

  // ---- Reading tickets -----------------------------------------------------------------
  const listed = Object.entries(CLUSTER_TICKET_KIND_INFO).filter(([, info]) => info.listed).map(([kind]) => kind);
  const publicWhere = (projectIds: string[]) => ({ visibility: "public", pending: false, kind: { in: listed }, OR: [{ projectId: null }, { projectId: { in: projectIds } }] });
  const row = (ticket: any, names: Map<string, string>) => ({
    number: ticket.number, code: clusterTicketCode(ticket.number), kind: ticket.kind, title: ticket.publicTitle || ticket.title, status: ticket.status, statusLabel: outsideStatusLabel(ticket), tone: clusterTicketStatus(ticket.kind, ticket.status).tone,
    done: !CLUSTER_TICKET_ACTIVE.includes(ticket.status), votes: ticket.votes, project: ticket.projectId ? { id: ticket.projectId, name: names.get(ticket.projectId) || "" } : null, createdAt: ticket.createdAt, updatedAt: ticket.lastActivityAt,
  });
  async function names() { const rows = await publicProjects(); return new Map<string, string>(rows.map((entry: any) => [String(entry.id), String(entry.externalName || entry.name)])); }

  app.get("/api/portal/public/tickets", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const query = z.object({ projectId: z.string().max(200).optional(), kind: z.enum(["bug", "idea"]).optional(), show: z.enum(["open", "done", "all"]).default("open"), q: z.string().trim().max(120).default(""), sort: z.enum(["recent", "votes", "new"]).default("recent"), offset: z.coerce.number().int().min(0).max(5000).default(0) }).parse(request.query || {});
    const projects = await names(), code = /^#?0*(\d{1,9})$/.exec(query.q);
    const where = { AND: [publicWhere([...projects.keys()]), {
      ...(query.projectId ? { projectId: query.projectId } : {}), ...(query.kind ? { kind: query.kind } : {}), ...(query.show === "all" ? {} : { status: { in: query.show === "open" ? CLUSTER_TICKET_ACTIVE : CLUSTER_TICKET_DONE } }),
      ...(code ? { number: Number(code[1]) } : query.q ? { OR: [{ publicTitle: { contains: query.q, mode: "insensitive" } }, { publicBody: { contains: query.q, mode: "insensitive" } }] } : {}),
    }] };
    const [rows, open, done] = await Promise.all([
      prisma.portalRequest.findMany({ where, orderBy: query.sort === "votes" ? [{ votes: "desc" }, { number: "desc" }] : query.sort === "new" ? { number: "desc" } : [{ lastActivityAt: "desc" }, { number: "desc" }], skip: query.offset, take: PAGE + 1 }),
      ...([CLUSTER_TICKET_ACTIVE, CLUSTER_TICKET_DONE].map((statuses) => prisma.portalRequest.count({ where: { AND: [publicWhere([...projects.keys()]), { ...(query.projectId ? { projectId: query.projectId } : {}), ...(query.kind ? { kind: query.kind } : {}), status: { in: statuses } }] } }))),
    ]);
    reply.header("Cache-Control", "no-store");
    return { tickets: rows.slice(0, PAGE).map((entry: any) => row(entry, projects)), more: rows.length > PAGE, counts: { open, done } };
  });

  // Tickets and answers that may already say what someone is about to write.
  app.get("/api/portal/public/similar", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const query = z.object({ q: z.string().trim().max(200).default(""), projectId: z.string().max(200).optional() }).parse(request.query || {});
    const words = [...new Set(query.q.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])].slice(0, 8);
    if (!words.length) return { tickets: [], faq: [] };
    const projects = await names();
    const score = (text: string) => words.filter((word) => text.toLowerCase().includes(word)).length, enough = Math.max(1, Math.ceil(words.length / 2));
    const rows = await prisma.portalRequest.findMany({ where: { AND: [publicWhere([...projects.keys()]), { status: { not: "duplicate" }, ...(query.projectId ? { projectId: query.projectId } : {}), OR: words.map((word) => ({ publicTitle: { contains: word, mode: "insensitive" } })) }] }, orderBy: { lastActivityAt: "desc" }, take: 100 });
    const project = query.projectId ? await publicProject(query.projectId) : null;
    return {
      tickets: rows.map((entry: any) => ({ entry, hits: score(entry.publicTitle || "") })).filter((found: any) => found.hits >= enough).sort((a: any, b: any) => b.hits - a.hits || b.entry.votes - a.entry.votes).slice(0, 3).map((found: any) => row(found.entry, projects)),
      faq: [...normalizeProjectPublicPage(project?.publicPage).faq, ...on.player.faq].map((entry) => ({ entry, hits: score(`${entry.question} ${entry.answer}`) })).filter((found) => found.hits >= enough).sort((a, b) => b.hits - a.hits).slice(0, 2).map((found) => found.entry),
    };
  });

  /** The ticket this person may open: public ones by number, theirs with the key. */
  async function openable(request: any, reply: any, number: number, key: string) {
    const ticket = await prisma.portalRequest.findUnique({ where: { number }, include: { duplicateOf: { select: { number: true, visibility: true } } } });
    const projects = await names();
    const visible = ticket && ticket.visibility === "public" && !ticket.pending && listed.includes(ticket.kind) && (!ticket.projectId || projects.has(ticket.projectId));
    if (key) {
      if (guard.keyLocked(request, number)) { reply.code(429).send({ ok: false, code: "TICKET_LOCKED", error: "Too many wrong keys. Try again in 15 minutes." }); return null; }
      if (ticket && ticket.audience !== "client" && ticketKeyMatches(ticket, key)) return { ticket, mine: true, visible: Boolean(visible), projects };
      guard.wrongKey(request, number);
      if (!visible) { reply.code(403).send({ ok: false, code: "TICKET_KEY", error: "That number and key don't match." }); return null; }
    }
    if (visible) return { ticket, mine: false, visible: true, projects };
    // The same answer whether it's private or was never there.
    reply.code(404).send({ ok: false, code: "TICKET_PRIVATE", error: "That ticket is private or doesn't exist. Private ones also need their key." });
    return null;
  }

  app.get("/api/portal/public/tickets/:number", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const { number } = numberParam.parse(request.params), { key, voter } = z.object({ key: keyText, voter: z.string().max(80).default("") }).parse(request.query || {});
    const found = await openable(request, reply, number, key);
    if (!found) return;
    const { ticket, mine, projects } = found, kind = clusterTicketKind(ticket.kind), info = CLUSTER_TICKET_KIND_INFO[kind];
    const [events, voted, messages, submission] = await Promise.all([
      prisma.portalRequestEvent.findMany({ where: { requestId: ticket.id, public: true }, orderBy: { createdAt: "asc" }, take: 100 }),
      voter ? prisma.portalRequestVote.findUnique({ where: { requestId_voter: { requestId: ticket.id, voter: guard.voter(voter) } }, select: { id: true } }) : null,
      mine ? outsideMessages(prisma, chat, ticket, (id) => `/api/portal/public/tickets/${ticket.number}/files/${id}?key=${encodeURIComponent(key.toUpperCase())}`) : null,
      ticket.submissionId ? prisma.studioFormSubmission.findUnique({ where: { id: ticket.submissionId }, select: { status: true } }) : null,
    ]);
    const stage = ticket.kind === "application" ? applicationStage(submission?.status || "submitted") : null;
    reply.header("Cache-Control", "no-store");
    return {
      ...row(ticket, projects), ...(stage ? { stage } : {}), mine, public: found.visible, visibility: mine ? ticket.visibility : "public", pending: mine && ticket.pending, chat: info.chat || Boolean(ticket.studioRepliedAt),
      title: mine && !ticket.publicTitle ? ticket.title : ticket.publicTitle || ticket.title, body: ticket.publicBody || "", version: ticket.version, platform: ticket.platform, voted: Boolean(voted),
      duplicateOf: ticket.duplicateOf?.visibility === "public" ? ticket.duplicateOf.number : null,
      history: events.map((entry: any) => ({ id: entry.id, type: entry.type, at: entry.createdAt, ...readDetail(entry.detail) })),
      ...(messages ? { messages } : {}),
      canFollow: found.visible && CLUSTER_TICKET_ACTIVE.includes(ticket.status) && !(mine && ticket.contactEmail) && on.player.follows && await tickets.canConfirm(),
      canWithdraw: mine && CLUSTER_TICKET_ACTIVE.includes(ticket.status) && ticket.kind !== "application",
    };
  });

  // What changed on the tickets this browser remembers.
  app.post("/api/portal/public/tickets/mine", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const { items } = z.object({ items: z.array(z.object({ number: z.number().int(), key: z.string().max(20) })).max(30) }).parse(request.body || {});
    if (guard.over(`mine:${guard.ip(request)}`, 200)) return reply.code(429).send({ ok: false, error: "Slow down a little." });
    const rows = await prisma.portalRequest.findMany({ where: { number: { in: items.map((item) => item.number) } } }), projects = await names();
    const submissions = new Map<string, string>((await prisma.studioFormSubmission.findMany({ where: { id: { in: rows.map((entry: any) => entry.submissionId).filter(Boolean) } }, select: { id: true, status: true } })).map((entry: any) => [String(entry.id), String(entry.status)]));
    reply.header("Cache-Control", "no-store");
    return { tickets: items.flatMap((item) => { const ticket = rows.find((entry: any) => entry.number === item.number); return ticket && ticketKeyMatches(ticket, item.key) ? [{ ...row(ticket, projects), title: ticket.publicTitle || ticket.title, repliedAt: ticket.studioRepliedAt, pending: ticket.pending, ...(ticket.submissionId ? { stage: applicationStage(submissions.get(ticket.submissionId) || "submitted") } : {}) }] : []; }) };
  });

  // ---- Sending ------------------------------------------------------------------------------
  app.get("/api/portal/public/challenge", async (request: any, reply: any) => {
    if (guard.over(`challenge:${guard.ip(request)}`, 60)) return reply.code(429).send({ ok: false, error: "Slow down a little." });
    reply.header("Cache-Control", "no-store");
    return guard.challenge();
  });

  app.post("/api/portal/public/tickets", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const { player } = on;
    const body = z.object({
      kind: z.enum(["bug", "idea", "support", "contact"]), title: line(CLUSTER_TICKET_LIMITS.title).pipe(z.string().min(3, "Add a title.")), body: z.string().max(20_000).transform(plainText).pipe(z.string().min(1, "Add some details.")),
      projectId: z.string().max(200).default(""), version: line(40).default(""), platform: line(40).default(""), category: z.string().max(40).default(""), name: line(120).default(""), company: line(120).default(""), email,
      keepPrivate: z.boolean().default(false), voter: z.string().max(80).default(""), files: attachmentsSchema(CLUSTER_TICKET_LIMITS.files, { outside: true }), ...proof,
    }).parse(request.body || {});
    // Only a bot fills in the hidden field.
    if (body.website) return reply.code(201).send({ ok: true, number: 0, code: "", key: "", uploads: [] });
    if (player.paused) return refuse(reply, player.pausedMessage || "Tickets are paused right now.", 409);
    const project = body.projectId ? await publicProject(body.projectId) : null, page = normalizeProjectPublicPage(project?.publicPage);
    if (body.projectId && !project) return refuse(reply, "Pick one of the listed projects.");
    if (body.kind === "contact" ? !player.contact.enabled : !player.types[body.kind] || (project && !page.types[body.kind])) return refuse(reply, "That isn't open right now.", 409);
    if (body.body.length > CLUSTER_TICKET_LIMITS[body.kind]) return refuse(reply, `Keep it under ${CLUSTER_TICKET_LIMITS[body.kind].toLocaleString("en")} characters.`);
    if (body.kind === "bug" && !project && (await publicProjects()).length) return refuse(reply, "Pick the project it's about.");
    if (body.kind === "support" && player.requireSupportEmail && !body.email) return refuse(reply, "Add your email so we can answer.");
    if (body.kind === "contact" && (!body.email || !body.name)) return refuse(reply, "Add your name and email.");
    if (body.kind === "contact" && !player.contact.reasons.some((reason) => reason.enabled && reason.key === body.category)) return refuse(reply, "Pick what it's about.");
    if (body.kind !== "contact" && body.files.some((file) => file.type === "application/pdf")) return refuse(reply, "Send pictures or videos.");
    if (!(await allowed(request, reply, body, body.email))) return;
    const known = body.kind === "contact" ? await contactByEmail(body.email) : null;
    const created = await tickets.open({
      audience: "player", kind: body.kind as ClusterTicketKind, title: body.title, body: body.body, files: body.files, projectId: project?.id, category: body.kind === "contact" ? body.category : null,
      version: page.versions.length && !page.versions.includes(body.version) ? null : body.version, platform: page.platforms.length && !page.platforms.includes(body.platform) ? null : body.platform,
      contactName: body.name, contactEmail: body.email, contactCompany: body.company, contactId: known?.id, senderHash: guard.senderHash(request), keepPrivate: body.keepPrivate, pending: body.kind === "contact" && await tickets.canConfirm(),
    });
    if (body.voter && created.row.visibility !== "private") {
      await prisma.portalRequestVote.create({ data: { requestId: created.row.id, voter: guard.voter(body.voter) } }).catch(() => undefined);
      await prisma.portalRequest.update({ where: { id: created.row.id }, data: { votes: 1 } });
    }
    return reply.code(201).send({ ok: true, number: created.row.number, code: clusterTicketCode(created.row.number), key: created.key, kind: created.row.kind, visibility: created.row.visibility, pending: created.row.pending, uploads: created.uploads });
  });
  const contactByEmail = async (address: string) => (await prisma.contact.findMany({ where: { shared: true, emails: { contains: address, mode: "insensitive" } }, select: { id: true, emails: true }, take: 20 })).find((entry: any) => { try { return JSON.parse(entry.emails).some((value: any) => String(value.value).toLowerCase() === address); } catch { return false; } }) || null;

  /** Their own ticket, or an answer that says why not. */
  async function own(request: any, reply: any, key: string) {
    const found = await openable(request, reply, numberParam.parse(request.params).number, key || "-");
    if (!found) return null;
    if (!found.mine) { reply.code(403).send({ ok: false, code: "TICKET_KEY", error: "That needs the ticket's key." }); return null; }
    return found.ticket;
  }
  app.put("/api/portal/public/tickets/:number/files/:fileId", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const { fileId } = z.object({ fileId: z.string().max(64) }).parse(request.params), query = z.object({ key: keyText, offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const ticket = await own(request, reply, query.key);
    if (!ticket) return;
    const file = await prisma.chatAttachment.findFirst({ where: { id: fileId, message: { conversationId: ticket.conversationId, authorId: null } } });
    return file ? chat.files.receive(file, query.offset, request.body, reply) : notFound(reply);
  });
  // Files the studio sent in a chat; what players send stays with the studio.
  app.get("/api/portal/public/tickets/:number/files/:fileId", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const { fileId } = z.object({ fileId: z.string().max(64) }).parse(request.params), ticket = await own(request, reply, z.object({ key: keyText }).parse(request.query || {}).key);
    if (!ticket) return;
    const file = await outsideFile(prisma, ticket, fileId);
    return file ? chat.files.send(file, request, reply) : notFound(reply);
  });
  app.post("/api/portal/public/tickets/:number/messages", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const body = z.object({ key: keyText, body: z.string().max(20_000).transform(plainText).pipe(z.string().max(4000, "Keep it under 4,000 characters.")).default(""), files: attachmentsSchema(CLUSTER_TICKET_LIMITS.files, { outside: true }) }).parse(request.body || {});
    if (guard.over(`msg:${guard.ip(request)}`, 30)) return reply.code(429).send({ ok: false, error: "Slow down a little and try again." });
    const ticket = await own(request, reply, body.key);
    if (!ticket) return;
    if (!body.body && !body.files.length) return refuse(reply, "Write something first.");
    if (["closed", "withdrawn"].includes(ticket.status)) return refuse(reply, "This ticket is closed. Send a new one if you still need us.", 409);
    if (await guard.blocked(guard.senderHash(request), ticket.contactEmail)) return refuse(reply, "This can't be sent from here.", 403);
    const sent = await tickets.requesterWrote(ticket, body.body, { files: body.files });
    return { ok: true, uploads: sent.uploads };
  });
  app.post("/api/portal/public/tickets/:number/vote", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const { voter } = z.object({ voter: z.string().min(16).max(80) }).parse(request.body || {}), { number } = numberParam.parse(request.params);
    const found = await openable(request, reply, number, "");
    if (!found) return;
    const id = guard.voter(voter), existing = await prisma.portalRequestVote.findUnique({ where: { requestId_voter: { requestId: found.ticket.id, voter: id } } });
    if (existing) await prisma.portalRequestVote.deleteMany({ where: { id: existing.id } });
    else {
      if (guard.over(`vote:${guard.ip(request)}:${number}`, 3, 86_400_000) || guard.over(`vote:${guard.ip(request)}`, 60)) return reply.code(429).send({ ok: false, error: "That's enough votes from here for now." });
      await prisma.portalRequestVote.create({ data: { requestId: found.ticket.id, voter: id } }).catch(() => undefined);
    }
    const votes = await prisma.portalRequestVote.count({ where: { requestId: found.ticket.id } });
    await prisma.portalRequest.update({ where: { id: found.ticket.id }, data: { votes } });
    tickets.changed(found.ticket.id);
    return { ok: true, votes, voted: !existing };
  });
  // An email when it moves. The answer is the same whether the address follows it already or not.
  app.post("/api/portal/public/tickets/:number/follow", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const body = z.object({ email: z.string().trim().toLowerCase().email("Write your email address.").max(200), ...proof }).parse(request.body || {});
    if (body.website) return { ok: true };
    const found = await openable(request, reply, numberParam.parse(request.params).number, "");
    if (!found) return;
    if (!on.player.follows || !(await tickets.canConfirm())) return refuse(reply, "Following by email isn't on right now.", 409);
    if (!CLUSTER_TICKET_ACTIVE.includes(found.ticket.status)) return refuse(reply, "This one is done already.", 409);
    if (!guard.solved(body.challenge, body.answer)) return refuse(reply, "The check behind the scenes ran out. Try again.", 409);
    if (guard.over(`follow:${guard.ip(request)}`, 10, 86_400_000) || guard.over(`follow-to:${body.email}`, 5, 86_400_000)) return refuse(reply, "That's a lot for one day. Try again tomorrow.", 429);
    if (await guard.blocked(guard.senderHash(request), body.email)) return refuse(reply, "This can't be sent from here.", 403);
    await tickets.follow(found.ticket, body.email);
    return { ok: true };
  });
  const followToken = z.object({ token: z.string().max(200) });
  app.post("/api/portal/public/follows/confirm", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const number = await tickets.confirmFollow(followToken.parse(request.body || {}).token);
    return number ? { ok: true, number } : refuse(reply, "That link doesn't work anymore.", 409);
  });
  app.post("/api/portal/public/follows/stop", async (request: any, reply: any) => {
    await tickets.unfollow(followToken.parse(request.body || {}).token);
    reply.send({ ok: true });
  });
  app.post("/api/portal/public/tickets/:number/withdraw", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const ticket = await own(request, reply, z.object({ key: keyText }).parse(request.body || {}).key);
    if (!ticket) return;
    if (!CLUSTER_TICKET_ACTIVE.includes(ticket.status) || ticket.kind === "application") return refuse(reply, "It's already closed.", 409);
    await tickets.setStatus(ticket, { status: "withdrawn", quiet: true }, null);
    if (ticket.visibility !== "private") await prisma.portalRequest.update({ where: { id: ticket.id }, data: { visibility: "private" } });
    return { ok: true };
  });
  app.post("/api/portal/public/tickets/:number/confirm", async (request: any, reply: any) => {
    if (!(await portalOn(reply))) return;
    const { key, token } = z.object({ key: keyText, token: z.string().max(200) }).parse(request.body || {}), ticket = await own(request, reply, key);
    if (!ticket) return;
    return await tickets.confirm(ticket, token) ? { ok: true } : refuse(reply, "That link doesn't work anymore.", 409);
  });

  // ---- Forms and joining -----------------------------------------------------------------------
  app.get("/api/portal/public/forms/:key", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const { key } = z.object({ key: z.string().max(120) }).parse(request.params), { join } = on.player;
    const form = (await openForms(prisma, playerPortalForms(on.player))).find((entry) => key === "join" ? entry.id === join.formId : entry.key === key);
    if (!form || (key === "join" && !join.enabled)) return notFound(reply);
    reply.header("Cache-Control", "no-store");
    return {
      open: form.open, title: form.title, description: form.description, application: form.purpose === "application",
      // Someone in the studio can read the application, and not send it.
      inStudio: form.purpose === "application" && join.outsideOnly && isStudioAccount(await getCurrentUser(request).catch(() => null)),
      ...(key === "join" ? { join: { cover: media(join.coverItemId), intro: join.intro, lookingFor: join.lookingFor, nextSteps: join.nextSteps } } : {}),
      document: form.open ? { form: serializeStudioForm(form.row, { publicView: true }), version: serializeStudioFormVersion(form.version, { publicView: true }) } : null,
    };
  });
  app.post("/api/portal/public/forms/:key", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    const { key } = z.object({ key: z.string().max(120) }).parse(request.params), offered = playerPortalForms(on.player), { challenge, answer, ...body } = (request.body || {}) as any;
    if (!(await allowed(request, reply, { challenge: String(challenge || ""), answer: String(answer || "") }))) return;
    request.body = body;
    return submitPublicForm(request, reply, key, (form) => offered.includes(form.id));
  });

  // ---- A contact's own link ------------------------------------------------------------------------
  app.post("/api/portal/public/contact-links/:token", async (request: any, reply: any) => {
    const on = await portalOn(reply);
    if (!on) return;
    if (guard.over(`link:${guard.ip(request)}`, 20)) return reply.code(429).send({ ok: false, error: "Too many tries. Wait a few minutes." });
    const { token } = z.object({ token: z.string().min(20).max(80) }).parse(request.params);
    const link = await prisma.contactChatLink.findUnique({ where: { tokenHash: linkTokenHash(token) }, include: { contact: true } });
    if (!link || link.revokedAt || (link.expiresAt && link.expiresAt < new Date())) return reply.code(404).send({ ok: false, error: "This link doesn't work anymore. Ask the studio for a new one." });
    const existing = link.requestId ? await prisma.portalRequest.findUnique({ where: { id: link.requestId } }) : null;
    if (existing) return { ok: true, number: existing.number, key: tickets.readKey(existing), name: link.contact.name };
    let address = "";
    try { address = String(JSON.parse(link.contact.emails)[0]?.value || ""); } catch { /* no email */ }
    const creator = link.createdById ? await prisma.user.findFirst({ where: { id: link.createdById, archived: false }, select: { id: true } }) : null;
    const created = await tickets.open({ audience: "player", kind: "contact", title: `Chat with ${link.contact.name}`, body: "", category: "business", contactName: link.contact.name, contactCompany: link.contact.company || null, contactEmail: address || null, contactId: link.contactId, senderHash: guard.senderHash(request) });
    if (creator) await tickets.transfer(created.row, { assigneeUserId: creator.id }, creator);
    await prisma.contactChatLink.update({ where: { id: link.id }, data: { requestId: created.row.id } });
    return { ok: true, number: created.row.number, key: created.key, name: link.contact.name };
  });
}
