import type { ContactAccess } from "../contacts/contacts-routes.js";
import { normalize, tokenize } from "./search-index-builder.js";
import { parseQuery, score } from "./search-query-runtime.js";
import type { SearchIndexItem } from "./search-index-types.js";
import type { CommandSearchQuery } from "./search-schemas.js";

export type SearchContactsDependencies = {
  prisma: any;
  access: ContactAccess;
  /** The studio's Contacts switch. Off means no contacts anywhere, Search included. */
  enabled: () => Promise<boolean>;
};

const CANDIDATE_LIMIT = 100;
const MATCH_FIELDS = ["name", "company", "role", "emails", "phones"] as const;

const entryValues = (value: unknown) => {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry?.value || "")).filter(Boolean) : [];
  } catch { return []; }
};

/**
 * Contacts aren't in the shared Search index: each one is private to whoever
 * added it unless it's shared, so they're read live, through the same
 * visibility rule as the Contacts page, on every search.
 */
export async function searchContacts(deps: SearchContactsDependencies, user: any, query: Pick<CommandSearchQuery, "q" | "scope" | "limit">) {
  if (query.scope !== "all" && query.scope !== "contact") return [];
  const parsed = parseQuery(query.q, query.scope);
  // Filters like status: or due: describe work, not people outside the studio.
  if (Object.keys(parsed.operators).some((key) => key !== "type")) return [];
  if (parsed.kinds.length && !parsed.kinds.includes("contact")) return [];
  const term = normalize(parsed.term);
  if (term.length < 2) return [];
  if (!(await deps.enabled())) return [];
  const tokens = tokenize(term, 6);
  const rows = await deps.prisma.contact.findMany({
    where: {
      AND: [
        await deps.access.visibleWhere(user),
        ...tokens.map((token) => ({ OR: MATCH_FIELDS.map((field) => ({ [field]: { contains: token, mode: "insensitive" } })) })),
      ],
    },
    select: { id: true, name: true, company: true, role: true, emails: true, phones: true, shared: true, ownerId: true, updatedAt: true, createdAt: true },
    orderBy: { updatedAt: "desc" },
    take: CANDIDATE_LIMIT,
  });
  const fuzzy = new Map<string, number>();
  return rows.flatMap((row: any) => {
    const emails = entryValues(row.emails), phones = entryValues(row.phones);
    const text = [row.name, row.company, row.role, ...emails, ...phones].join(" ");
    const normalizedText = normalize(text);
    const updatedAt = row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt ? String(row.updatedAt) : null;
    const item = {
      kind: "contact", normalizedTitle: normalize(row.name), normalizedText,
      tokens: [...new Set(tokenize(normalizedText, 60))], relationshipTerms: [], updatedAt,
    } as unknown as SearchIndexItem;
    const ranked = score(item, term, fuzzy);
    if (ranked.value < 0) return [];
    return [{
      id: String(row.id),
      kind: "contact" as const,
      title: String(row.name),
      detail: [row.role, row.company].filter(Boolean).join(" · ") || emails[0] || "Contact",
      resource: { kind: "contact" as const, id: String(row.id) },
      projectId: null, projectName: null,
      updatedAt,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt ? String(row.createdAt) : null,
      flags: [row.shared ? "shared" : "private", row.ownerId === user.id ? "mine" : null].filter(Boolean) as string[],
      labels: [], categories: [],
      score: ranked.value,
      matchReason: ranked.reason,
    }];
  }).sort((left: { score: number; title: string }, right: { score: number; title: string }) => right.score - left.score || left.title.localeCompare(right.title))
    .slice(0, Math.max(1, query.limit));
}
