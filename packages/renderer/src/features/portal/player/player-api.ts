import type { ClusterFaqEntry, ClusterTicketTypeSwitches } from "@cluster/shared";
import { api, ApiError, API_URL } from "../../../core/api";

export type PublicTicket = { number: number; code: string; kind: string; title: string; status: string; statusLabel: string; tone: string; done: boolean; votes: number; project: { id: string; name: string } | null; createdAt: string; updatedAt: string; stage?: string; repliedAt?: string | null; pending?: boolean };
export type PublicProject = { id: string; name: string; color: string | null; summary: string; cover: string | null; logo: string | null };
export type News = { id: string; title: string; body: string; publishedAt: string };
export type TopButton = { label: string; icon: string | null; look: "filled" | "plain" | "icon"; color: string | null; path: string | null; url: string | null };
export type PortalHome = {
  buttons: TopButton[];
  studioName: string; tagline: string; faq: ClusterFaqEntry[]; news: News[]; paused: string | null; types: ClusterTicketTypeSwitches; requireSupportEmail: boolean;
  projects: PublicProject[]; featuredProjectId: string | null; archive: Array<PublicProject & { archivedAt: string }>;
  join: { open: boolean; title: string; cover: string | null; intro: string } | null; forms: Array<{ key: string; title: string; description: string | null }>;
  contact: { replyTime: string; reasons: Array<{ key: string; label: string }> } | null;
};
export type ProjectPage = PublicProject & { videoUrl: string; screenshots: string[]; buyUrl: string; buyLabel: string; links: Array<{ label: string; url: string }>; faq: ClusterFaqEntry[]; versions: string[]; platforms: string[]; types: ClusterTicketTypeSwitches; news: News[]; videos: Array<{ videoId: string; title: string; thumbnailUrl: string | null; publishedAt: string | null }> };
export type TicketMessage = { id: string; from: "studio" | "you"; body: string; at: string; files: Array<{ id: string; name: string; type: string; state: string; note: string | null; url: string | null }> };
export type TicketPage = PublicTicket & {
  mine: boolean; public: boolean; visibility: string; chat: boolean; body: string; version: string | null; platform: string | null; voted: boolean; duplicateOf: number | null; canWithdraw: boolean; canFollow: boolean; messages?: TicketMessage[];
  history: Array<{ id: string; type: string; at: string; label?: string; to?: string; duplicateOf?: number }>;
};

/** What went wrong, in words, without the codes the studio's own screens show. */
export const said = (error: unknown, otherwise: string) => error instanceof ApiError ? error.userMessage : error instanceof Error ? error.message : otherwise;
export const picture = (path: string, width: number) => `${API_URL}${path}?w=${width}`;

// ---- What this browser remembers ------------------------------------------------
export type Saved = { number: number; code: string; key: string; title: string; kind: string; seenAt?: string };
const STORE = "cluster.portal.tickets", VOTER = "cluster.portal.voter";
const read = <T>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) || "null") ?? fallback; } catch { return fallback; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };
export const savedTickets = (): Saved[] => { const value = read<Saved[]>(STORE, []); return Array.isArray(value) ? value : []; };
export const savedKey = (number: number) => savedTickets().find((entry) => entry.number === number)?.key || "";
export const rememberTicket = (entry: Saved) => write(STORE, [entry, ...savedTickets().filter((item) => item.number !== entry.number)].slice(0, 30));
export const forgetTicket = (number: number) => write(STORE, savedTickets().filter((item) => item.number !== number));
/** Tickets this browser asked to get emails about. */
const FOLLOWS = "cluster.portal.follows";
export const isFollowing = (number: number) => read<number[]>(FOLLOWS, []).includes(number);
export const rememberFollow = (number: number, on: boolean) => write(FOLLOWS, [...(on ? [number] : []), ...read<number[]>(FOLLOWS, []).filter((entry) => entry !== number)].slice(0, 200));
/** One vote per browser, without knowing whose it is. */
export function voterId() {
  const saved = read<string>(VOTER, "");
  if (saved) return saved;
  const made = [...crypto.getRandomValues(new Uint8Array(18))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  write(VOTER, made);
  return made;
}
export type Draft = Record<string, string>;
export const readDraft = (key: string) => read<Draft>(`cluster.portal.draft.${key}`, {});
export const saveDraft = (key: string, value: Draft | null) => { if (value) write(`cluster.portal.draft.${key}`, value); else { try { localStorage.removeItem(`cluster.portal.draft.${key}`); } catch { /* private mode */ } } };

// ---- The sum that keeps bots out ---------------------------------------------------
// Written out because crypto.subtle is missing on plain http addresses.
const K = new Uint32Array(64), INITIAL = new Uint32Array(8);
{ let count = 0; for (let n = 2; count < 64; n += 1) { let prime = true; for (let d = 2; d * d <= n; d += 1) if (n % d === 0) { prime = false; break; } if (!prime) continue; if (count < 8) INITIAL[count] = (Math.sqrt(n) % 1) * 4294967296; K[count] = (Math.cbrt(n) % 1) * 4294967296; count += 1; } }
/** The first 32 bits of the SHA-256 of a short piece of ASCII text. */
export function sha256Head(text: string) {
  const length = text.length, blocks = Math.ceil((length + 9) / 64), words = new Uint32Array(blocks * 16), w = new Uint32Array(64), h = Uint32Array.from(INITIAL);
  for (let i = 0; i < length; i += 1) words[i >> 2]! |= text.charCodeAt(i) << (24 - (i % 4) * 8);
  words[length >> 2]! |= 0x80 << (24 - (length % 4) * 8);
  words[blocks * 16 - 1] = length * 8;
  const turn = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < blocks; block += 1) {
    for (let i = 0; i < 64; i += 1) {
      if (i < 16) { w[i] = words[block * 16 + i]!; continue; }
      const a = w[i - 15]!, b = w[i - 2]!;
      w[i] = w[i - 16]! + (turn(a, 7) ^ turn(a, 18) ^ (a >>> 3)) + w[i - 7]! + (turn(b, 17) ^ turn(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, last] = h as unknown as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i += 1) {
      const one = (last + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0, two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      last = g; g = f; f = e; e = (d + one) | 0; d = c; c = b; b = a; a = (one + two) | 0;
    }
    [a, b, c, d, e, f, g, last].forEach((value, i) => { h[i] = h[i]! + value; });
  }
  return h[0]!;
}
export async function proof() {
  const { challenge, bits } = await api<{ challenge: string; bits: number }>("/api/portal/public/challenge");
  for (let answer = 0; ; answer += 1) {
    if (sha256Head(`${challenge}:${answer}`) >>> (32 - bits) === 0) return { challenge, answer: String(answer) };
    if (answer % 4000 === 3999) await new Promise((resolve) => setTimeout(resolve));
  }
}

// ---- Files --------------------------------------------------------------------------
const CHUNK = 4 * 1024 * 1024;
/** Send each picked file in pieces; the ones that didn't make it come back by name. */
export async function sendFiles(url: (id: string, offset: number) => string, uploads: Array<{ id: string; name: string }>, files: File[], onProgress: (percent: number) => void) {
  const total = files.reduce((sum, file) => sum + file.size, 0) || 1, failed: string[] = [];
  let sent = 0;
  for (const [index, upload] of uploads.entries()) {
    const file = files[index];
    if (!file) continue;
    try {
      for (let offset = 0; offset < file.size; offset += CHUNK) {
        const piece = file.slice(offset, Math.min(file.size, offset + CHUNK)), put = () => api(url(upload.id, offset), { method: "PUT", headers: new Headers({ "Content-Type": "application/octet-stream" }), body: piece, skipCacheInvalidation: true, timeoutMs: 120_000 });
        await put().catch(async () => { await new Promise((resolve) => setTimeout(resolve, 2500)); return put(); });
        sent += piece.size; onProgress(Math.round(sent / total * 100));
      }
    } catch { failed.push(file.name); }
  }
  return failed;
}
