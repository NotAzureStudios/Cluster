/**
 * What changed between two versions, from the notes published with each
 * release. Shown to admins as plain text before and after an update; the signed
 * update feed alone decides what can be installed.
 */
export type ServerReleaseNotes = { version: string; publishedAt: string | null; changes: string[] };

const RELEASES = "https://api.github.com/repos/NotAzureStudios/Cluster/releases?per_page=50";
const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

function order(version: string) {
  const match = VERSION.exec(version.startsWith("v") ? version : `v${version}`);
  return match ? Number(match[1]) * 1e8 + Number(match[2]) * 1e4 + Number(match[3]) : null;
}

/** The bullet list under "Changes", without release bookkeeping. */
export function releaseChanges(body: string) {
  return String(body || "").split(/\r?\n/)
    .map((line) => /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim() || "")
    .filter((line) => line && !/^(release|merge|chore|ci|test|tests)\b/i.test(line))
    .map((line) => line.length > 200 ? `${line.slice(0, 199)}…` : line)
    .slice(0, 40);
}

export function notesBetween(releases: readonly any[], from: string, to: string): ServerReleaseNotes[] {
  const after = order(from);
  const until = order(to);
  if (until == null) return [];
  return releases
    .filter((row) => !row?.draft && !row?.prerelease && VERSION.test(String(row?.tag_name)))
    .map((row) => ({ rank: order(row.tag_name)!, version: String(row.tag_name).slice(1), publishedAt: row.published_at || null, changes: releaseChanges(row.body) }))
    .filter((row) => row.rank <= until && (after == null || after >= until ? row.rank === until : row.rank > after) && row.changes.length)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 12)
    .map(({ rank: _rank, ...row }) => row);
}

let cached: { at: number; releases: any[] } | null = null;

export async function serverReleaseNotes(from: string, to: string, request: typeof fetch = fetch, now = Date.now()) {
  if (!cached || now - cached.at > 30 * 60_000) {
    const response = await request(RELEASES, { headers: { Accept: "application/vnd.github+json", "User-Agent": "Cluster" }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Release notes aren't available (${response.status}).`);
    const releases = await response.json();
    cached = { at: now, releases: Array.isArray(releases) ? releases : [] };
  }
  return notesBetween(cached.releases, from, to);
}
