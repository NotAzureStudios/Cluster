import { z } from "zod";
import { contactsFromVCard, contactToVCard } from "./vcard.js";

type Deps = {
  app: any; prisma: any; authorization: any;
  getCurrentUser: (request: any) => Promise<any>;
  access: ContactAccess;
};

const MAX_ENTRIES = 8;
const entry = z.object({ label: z.string().trim().max(40).default(""), value: z.string().trim().min(1).max(200) });
// No defaults here: a PATCH must leave out what it doesn't change.
const fields = {
  name: z.string().trim().min(1).max(160),
  company: z.string().trim().max(160),
  role: z.string().trim().max(160),
  emails: z.array(entry).max(MAX_ENTRIES),
  phones: z.array(entry).max(MAX_ENTRIES),
  website: z.string().trim().max(400),
  address: z.string().trim().max(600),
  birthday: z.string().trim().regex(/^(?:\d{4}|-)-\d{2}-\d{2}$/).or(z.literal("")),
  notes: z.string().max(10_000),
  shared: z.boolean(),
};
const createSchema = z.object(fields).partial().required({ name: true });
const patchSchema = z.object(fields).partial();
const idParam = z.object({ id: z.string().min(1).max(200) });
const listQuery = z.object({ q: z.string().trim().max(120).default(""), scope: z.enum(["all", "shared", "mine"]).default("all"), limit: z.coerce.number().int().min(1).max(500).default(500) });

const ownerSelect = { id: true, displayName: true, preferredName: true, username: true };
const ownerName = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Someone");
const parseEntries = (value: string) => { try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };

export type ContactAccess = ReturnType<typeof contactAccess>;

/** Who sees a contact: whoever added it, everyone while it's shared (and sharing is on), and anyone it was sent to in a chat. */
export function contactAccess(prisma: any, readSettings: () => Promise<Record<string, any>>) {
  const sharingOn = async () => (await readSettings()).contactsAllowShared !== false;
  async function visibleWhere(user: any) {
    return (await sharingOn()) ? { OR: [{ ownerId: user.id }, { shared: true }] } : { ownerId: user.id };
  }
  async function contactFor(id: string, user: any) {
    const row = await prisma.contact.findFirst({ where: { id, ...(await visibleWhere(user)) }, include: { owner: { select: ownerSelect } } });
    if (row) return row;
    const sent = await prisma.chatMessage.findFirst({ where: { deletedAt: null, objects: { contains: JSON.stringify({ kind: "contact", id }) }, conversation: { participants: { some: { userId: user.id } } } }, select: { id: true } });
    return sent ? prisma.contact.findUnique({ where: { id }, include: { owner: { select: ownerSelect } } }) : null;
  }
  return { sharingOn, visibleWhere, contactFor };
}

/** Contacts: people outside the studio. Private to whoever adds them, or shared with the studio. */
export function registerContactsRoutes({ app, prisma, authorization, getCurrentUser, access }: Deps) {
  const { sharingOn, visibleWhere, contactFor } = access;
  const manages = (user: any) => Boolean(user?.isAdmin) || authorization.hasToolPermission(user, user?.workspaceRole, "contacts", "manage");

  const view = (row: any, user: any) => ({
    id: row.id, name: row.name, company: row.company, role: row.role,
    emails: parseEntries(row.emails), phones: parseEntries(row.phones),
    website: row.website, address: row.address, birthday: row.birthday, notes: row.notes,
    shared: row.shared, owner: { id: row.owner.id, name: ownerName(row.owner) },
    mine: row.ownerId === user.id,
    canEdit: row.ownerId === user.id || (row.shared && authorization.hasToolPermission(user, user.workspaceRole, "contacts", "edit")) || manages(user),
    canDelete: row.ownerId === user.id || manages(user),
    updatedAt: row.updatedAt,
  });
  const stored = (data: Record<string, any>) => ({ ...data, ...(data.emails ? { emails: JSON.stringify(data.emails) } : {}), ...(data.phones ? { phones: JSON.stringify(data.phones) } : {}) });

  async function member(request: any, reply: any) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    return user;
  }

  app.get("/api/contacts", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const { q, scope, limit } = listQuery.parse(request.query || {});
    const where: any = { AND: [await visibleWhere(user)] };
    if (scope === "mine") where.AND.push({ ownerId: user.id });
    if (scope === "shared") where.AND.push({ shared: true });
    if (q) where.AND.push({ OR: ["name", "company", "role", "emails", "phones", "notes"].map((field) => ({ [field]: { contains: q, mode: "insensitive" } })) });
    const rows = await prisma.contact.findMany({ where, include: { owner: { select: ownerSelect } }, orderBy: { name: "asc" }, take: limit });
    return { ok: true, sharing: await sharingOn(), contacts: rows.map((row: any) => view(row, user)) };
  });

  app.get("/api/contacts/:id", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const row = await contactFor(idParam.parse(request.params).id, user);
    if (!row) return reply.code(404).send({ ok: false, code: "CONTACT_NOT_FOUND", error: "That contact isn't available." });
    return { ok: true, contact: view(row, user) };
  });

  app.post("/api/contacts", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const body = createSchema.parse(request.body || {});
    if (body.shared && !(await sharingOn())) return reply.code(400).send({ ok: false, error: "Shared contacts are off for this studio." });
    const row = await prisma.contact.create({ data: { ...stored(body), ownerId: user.id }, include: { owner: { select: ownerSelect } } });
    return { ok: true, contact: view(row, user) };
  });

  app.patch("/api/contacts/:id", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const body = patchSchema.parse(request.body || {});
    const row = await prisma.contact.findFirst({ where: { id, ...(await visibleWhere(user)) }, include: { owner: { select: ownerSelect } } });
    if (!row) return reply.code(404).send({ ok: false, code: "CONTACT_NOT_FOUND", error: "That contact isn't available." });
    const current = view(row, user);
    if (!current.canEdit) return reply.code(403).send({ ok: false, error: "Only the person who added it can change this contact." });
    if (body.shared !== undefined && body.shared !== row.shared) {
      if (!current.canDelete) return reply.code(403).send({ ok: false, error: "Only the person who added it can change who sees it." });
      if (body.shared && !(await sharingOn())) return reply.code(400).send({ ok: false, error: "Shared contacts are off for this studio." });
    }
    const next = await prisma.contact.update({ where: { id }, data: stored(body), include: { owner: { select: ownerSelect } } });
    return { ok: true, contact: view(next, user) };
  });

  app.delete("/api/contacts/:id", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const row = await prisma.contact.findFirst({ where: { id, ...(await visibleWhere(user)) }, include: { owner: { select: ownerSelect } } });
    if (!row) return reply.code(404).send({ ok: false, code: "CONTACT_NOT_FOUND", error: "That contact isn't available." });
    if (!view(row, user).canDelete) return reply.code(403).send({ ok: false, error: "Only the person who added it can delete this contact." });
    await prisma.contact.delete({ where: { id } });
    return { ok: true };
  });

  /** A copy in your own contacts, private: for a contact someone sent you. */
  app.post("/api/contacts/:id/copy", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const row = await contactFor(idParam.parse(request.params).id, user);
    if (!row) return reply.code(404).send({ ok: false, code: "CONTACT_NOT_FOUND", error: "That contact isn't available." });
    const { name, company, role, emails, phones, website, address, birthday, notes } = row;
    const copy = await prisma.contact.create({ data: { name, company, role, emails, phones, website, address, birthday, notes, ownerId: user.id, shared: false }, include: { owner: { select: ownerSelect } } });
    return { ok: true, contact: view(copy, user) };
  });

  app.get("/api/contacts/:id/vcard", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const row = await contactFor(idParam.parse(request.params).id, user);
    if (!row) return reply.code(404).send({ ok: false, code: "CONTACT_NOT_FOUND", error: "That contact isn't available." });
    const fileName = `${row.name.replace(/[^\w .-]+/g, "").trim() || "contact"}.vcf`;
    reply.header("content-type", "text/vcard; charset=utf-8").header("content-disposition", `attachment; filename="${fileName}"`);
    return contactToVCard({ ...row, emails: parseEntries(row.emails), phones: parseEntries(row.phones) });
  });

  /** Contacts from a .vcf file (one or many cards), added as your own. */
  app.post("/api/contacts/import", async (request: any, reply: any) => {
    const user = await member(request, reply); if (!user) return;
    const { text, shared } = z.object({ text: z.string().min(1).max(16_000_000), shared: z.boolean().default(false) }).parse(request.body || {});
    if (shared && !(await sharingOn())) return reply.code(400).send({ ok: false, error: "Shared contacts are off for this studio." });
    const cards = contactsFromVCard(text).map((card) => createSchema.safeParse({ ...card, shared })).filter((result) => result.success).map((result) => result.data!);
    if (!cards.length) return reply.code(400).send({ ok: false, error: "No contacts found in that file." });
    if (cards.length > 2000) return reply.code(400).send({ ok: false, error: "That file has more than 2,000 contacts." });
    await prisma.contact.createMany({ data: cards.map((card) => ({ ...stored(card), ownerId: user.id })) });
    return { ok: true, imported: cards.length };
  });
}
