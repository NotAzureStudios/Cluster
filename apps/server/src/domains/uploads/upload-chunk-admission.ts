import { availableParallelism } from "node:os";

export type BufferedUploadRange = { start: number; end: number; total: number; bytes: number };
type HeaderDecision =
  | { ok: true; range: BufferedUploadRange }
  | { ok: false; status: 400 | 413; code: string; message: string };

/** Early, pre-body admission only. The durable writer still validates every
 * byte and commits the offset conditionally after fsync. */
export function preflightBufferedChunkHeaders(
  headers: { "content-range"?: unknown; "content-length"?: unknown },
  maxBytes: number,
): HeaderDecision {
  const header = typeof headers["content-range"] === "string" ? headers["content-range"] : "";
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/.exec(header);
  if (!match) return { ok: false, status: 400, code: "UPLOAD_RANGE_REQUIRED", message: "Content-Range is required." };
  const start = Number(match[1]), end = Number(match[2]), total = Number(match[3]);
  const bytes = end - start + 1;
  if (![start, end, total, bytes].every(Number.isSafeInteger) || start < 0 || end < start || end >= total || total < 1 || bytes < 1) {
    return { ok: false, status: 400, code: "UPLOAD_RANGE_INVALID", message: "Upload chunk range is invalid." };
  }
  if (bytes > maxBytes) {
    return { ok: false, status: 413, code: "UPLOAD_CHUNK_TOO_LARGE", message: "Upload chunk exceeds the configured limit." };
  }
  const lengthHeader = headers["content-length"];
  if (lengthHeader !== undefined) {
    if (typeof lengthHeader !== "string" || !/^\d+$/.test(lengthHeader)) {
      return { ok: false, status: 400, code: "UPLOAD_LENGTH_INVALID", message: "Upload chunk length is invalid." };
    }
    const length = Number(lengthHeader);
    if (!Number.isSafeInteger(length) || length < 1 || length !== bytes) {
      return { ok: false, status: 400, code: "UPLOAD_LENGTH_INVALID", message: "Upload chunk length does not match Content-Range." };
    }
  }
  // Chunked-transfer clients without Content-Length remain supported; the
  // existing Fastify 8 MiB parser cap and durable byte-range check still apply.
  return { ok: true, range: { start, end, total, bytes } };
}

export function bufferedUploadAdmissionLimit(raw: unknown = process.env.CLUSTER_UPLOAD_BUFFERED_CHUNKS_MAX) {
  const value = Number(raw);
  const fallback = Math.max(2, Math.min(8, availableParallelism()));
  return raw === undefined || raw === null || raw === "" || !Number.isFinite(value)
    ? fallback : Math.max(1, Math.min(16, Math.floor(value)));
}

/** A held slot is a buffered chunk in flight. Nothing legitimate holds one
 * for minutes; a slot older than this was leaked and is reclaimed. */
const STALE_ADMISSION_MS = 2 * 60_000;

export function createBufferedUploadAdmission(maxConcurrent = bufferedUploadAdmissionLimit(), now: () => number = Date.now) {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 16) throw new Error("Invalid buffered upload concurrency limit.");
  let denied = 0;
  // The durable local writer has exactly one committed offset per upload.
  // Do not buffer parallel competing requests for that same upload session.
  // A holder may be superseded: a browser that timed out and retried owns
  // the upload, while its abandoned request can sit half-received for minutes.
  const holders = new Set<{ sessionId?: string; acquiredAt: number; release: () => void; supersede?: () => boolean }>();
  const reclaimStale = () => {
    const cutoff = now() - STALE_ADMISSION_MS;
    for (const holder of holders) if (holder.acquiredAt < cutoff) holder.release();
  };
  return {
    acquire(sessionId?: string, supersede?: () => boolean): (() => void) | null {
      reclaimStale();
      const current = sessionId !== undefined ? [...holders].find((holder) => holder.sessionId === sessionId) : undefined;
      if (current && current.supersede?.()) current.release();
      const busy = sessionId !== undefined && [...holders].some((holder) => holder.sessionId === sessionId);
      if (holders.size >= maxConcurrent || busy) {
        denied++;
        return null;
      }
      const holder = { sessionId, acquiredAt: now(), supersede, release: () => { holders.delete(holder); } };
      holders.add(holder);
      return holder.release;
    },
    snapshot() { return { active: holders.size, limit: maxConcurrent, rejected: denied }; },
  };
}
