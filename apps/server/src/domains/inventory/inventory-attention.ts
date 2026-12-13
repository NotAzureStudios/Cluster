/**
 * Everything in Inventory that needs someone to act, from one set of rules, so
 * the overview, the sidebar badges and each section always agree.
 */

export type InventorySection = "equipment" | "licenses" | "keys" | "secrets" | "domains" | "approvals";
export type AttentionTone = "danger" | "warning" | "info";
/** `reason` is the sentence for lists; `badge` is the two-word status for a row or panel. */
export type AttentionItem = { section: InventorySection; kind: "asset" | "domain" | "pool" | "secret" | "approval"; id: string; title: string; reason: string; badge: string; tone: AttentionTone; due: string | null };

const DAY = 86_400_000;
/** Renewals and domains show a month ahead; seats, keys and secrets a week. */
export const RENEWAL_WINDOW_DAYS = 30;
export const EXPIRY_WINDOW_DAYS = 7;

export const sectionOfKind = (kind: string): InventorySection => kind === "license" || kind === "digital" ? "licenses" : "equipment";
/** Whole calendar days (UTC), so a date due on the 9th is "4d ago" all day on the 13th. */
const daysUntil = (date: Date | string, now: Date) => Math.floor(new Date(date).getTime() / DAY) - Math.floor(now.getTime() / DAY);
const badgeText = (days: number, soon: string, late: string) => days < 0 ? late : days === 0 ? `${soon} today` : `${soon} in ${days}d`;
const dueText = (days: number, soon: string, late: string) => days < 0 ? `${late} ${-days}d ago` : days === 0 ? `${soon} today` : `${soon} in ${days}d`;
const toneFor = (days: number, warnAt = 7): AttentionTone => days < 0 ? "danger" : days <= warnAt ? "warning" : "info";

export type AttentionSources = {
  renewals: Array<{ id: string; title: string; kind: string; renewsOn: Date | string }>;
  domains: Array<{ id: string; domain: string; expiresOn: Date | string }>;
  reclaim: Array<{ assetId: string; assetTitle: string; kind?: string | null; userName: string; reason: "left" | "overdue" | "unused"; dueAt?: Date | string | null }>;
  seats: Array<{ assetId: string; assetTitle: string; userName: string; expiresAt: Date | string }>;
  keys: Array<{ poolId: string; poolTitle: string; expiresAt: Date | string }>;
  secrets: Array<{ id: string; name: string; expiresAt: Date | string }>;
  lowStock: Array<{ id: string; title: string; stockOnHand: number }>;
  approvals: { access: number; rotations: number };
};

export function attentionItems(sources: AttentionSources, now = new Date()): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const asset of sources.renewals) {
    const days = daysUntil(asset.renewsOn, now);
    items.push({ section: sectionOfKind(asset.kind), kind: "asset", id: asset.id, title: asset.title, reason: dueText(days, "Renews", "Renewal was due"), badge: badgeText(days, "Renews", "Renewal overdue"), tone: toneFor(days), due: new Date(asset.renewsOn).toISOString() });
  }
  for (const domain of sources.domains) {
    const days = daysUntil(domain.expiresOn, now);
    items.push({ section: "domains", kind: "domain", id: domain.id, title: domain.domain, reason: dueText(days, "Expires", "Expired"), badge: badgeText(days, "Expires", "Expired"), tone: toneFor(days, 14), due: new Date(domain.expiresOn).toISOString() });
  }
  for (const row of sources.reclaim) {
    const reason = row.reason === "left" ? `${row.userName} has left` : row.reason === "overdue" ? `Overdue from ${row.userName}` : `${row.userName} isn't using it`;
    items.push({ section: sectionOfKind(String(row.kind || "")), kind: "asset", id: row.assetId, title: row.assetTitle, reason, badge: row.reason === "left" ? "Holder left" : row.reason === "overdue" ? "Overdue" : "Unused", tone: row.reason === "unused" ? "info" : "danger", due: row.dueAt ? new Date(row.dueAt).toISOString() : null });
  }
  for (const seat of sources.seats) {
    const days = daysUntil(seat.expiresAt, now);
    items.push({ section: "licenses", kind: "asset", id: seat.assetId, title: seat.assetTitle, reason: `${seat.userName}'s seat ${days < 0 ? "has expired" : days === 0 ? "expires today" : `expires in ${days}d`}`, badge: badgeText(days, "Seat ends", "Seat expired"), tone: toneFor(days, 3), due: new Date(seat.expiresAt).toISOString() });
  }
  // Keys and secrets are grouped per pool/secret: one line, not one per key.
  const pools = new Map<string, { title: string; expired: number; soon: number; first: Date }>();
  for (const key of sources.keys) {
    const entry = pools.get(key.poolId) || { title: key.poolTitle, expired: 0, soon: 0, first: new Date(key.expiresAt) };
    if (new Date(key.expiresAt) <= now) entry.expired += 1; else entry.soon += 1;
    if (new Date(key.expiresAt) < entry.first) entry.first = new Date(key.expiresAt);
    pools.set(key.poolId, entry);
  }
  for (const [id, pool] of pools) {
    items.push({ section: "keys", kind: "pool", id, title: pool.title, badge: pool.expired ? `${pool.expired} expired` : `${pool.soon} expiring`, tone: pool.expired ? "danger" : "warning", due: pool.first.toISOString(),
      reason: [pool.expired ? `${pool.expired} key${pool.expired === 1 ? "" : "s"} expired` : "", pool.soon ? `${pool.soon} expiring` : ""].filter(Boolean).join(", ") });
  }
  for (const secret of sources.secrets) {
    const days = daysUntil(secret.expiresAt, now);
    items.push({ section: "secrets", kind: "secret", id: secret.id, title: secret.name, reason: dueText(days, "Expires", "Expired"), badge: badgeText(days, "Expires", "Expired"), tone: toneFor(days), due: new Date(secret.expiresAt).toISOString() });
  }
  for (const asset of sources.lowStock) items.push({ section: "equipment", kind: "asset", id: asset.id, title: asset.title, reason: `${asset.stockOnHand} left`, badge: asset.stockOnHand <= 0 ? "Out of stock" : `${asset.stockOnHand} left`, tone: asset.stockOnHand <= 0 ? "danger" : "warning", due: null });
  const pending = sources.approvals.access + sources.approvals.rotations;
  if (pending) items.push({ section: "approvals", kind: "approval", id: "pending", title: `${pending} request${pending === 1 ? "" : "s"} to review`, badge: `${pending} waiting`, reason: [sources.approvals.access ? `${sources.approvals.access} access` : "", sources.approvals.rotations ? `${sources.approvals.rotations} secret rotation` : ""].filter(Boolean).join(", "), tone: "warning", due: null });
  const rank: Record<AttentionTone, number> = { danger: 0, warning: 1, info: 2 };
  return items.sort((a, b) => rank[a.tone] - rank[b.tone] || (a.due ? new Date(a.due).getTime() : Infinity) - (b.due ? new Date(b.due).getTime() : Infinity) || a.title.localeCompare(b.title));
}

/** How many items in each section need action, for the sidebar. Info-only items don't count. */
export function attentionBySection(items: AttentionItem[]) {
  const counts: Record<InventorySection, number> = { equipment: 0, licenses: 0, keys: 0, secrets: 0, domains: 0, approvals: 0 };
  const seen = new Set<string>();
  for (const item of items) {
    if (item.tone === "info") continue;
    const key = `${item.section}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts[item.section] += 1;
  }
  return counts;
}

export { DAY as ATTENTION_DAY_MS };
