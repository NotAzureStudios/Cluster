// Uploads running right now in this window. Queued/failed uploads live in the
// offline store; this covers the online path so the Transfer Center can show
// progress while bytes are moving, and keeps a short list of what finished.
export type LiveUpload = {
  id: string;
  fileName: string;
  totalBytes: number;
  receivedBytes: number;
  phase: "staging" | "verifying" | "finalizing";
  startedAt: number;
  /** Offline queue record behind this upload, if any. */
  queueId?: string;
  /** The queue record can stop this upload's network transfer. */
  pausable?: boolean;
};
export type FinishedUpload = { id: string; fileName: string; totalBytes: number; startedAt: number; completedAt: number };

const MAX_FINISHED = 20;
let uploads: LiveUpload[] = [];
let finished: FinishedUpload[] = [];
const listeners = new Set<() => void>();
const publish = () => { for (const listener of listeners) listener(); };

export function getLiveUploads() { return uploads; }
export function getFinishedUploads() { return finished; }
export function subscribeLiveUploads(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function clearFinishedUploads(id?: string) {
  finished = id ? finished.filter((item) => item.id !== id) : [];
  publish();
}

export function startLiveUpload(fileName: string, totalBytes: number, queue: { queueId?: string; pausable?: boolean } = {}) {
  const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const startedAt = Date.now();
  uploads = [...uploads, { id, fileName, totalBytes, receivedBytes: 0, phase: "staging", startedAt, ...queue }];
  publish();
  let lastPublish = 0;
  let open = true;
  const remove = () => {
    if (!open) return false;
    open = false;
    uploads = uploads.filter((upload) => upload.id !== id);
    return true;
  };
  return {
    update(receivedBytes: number, phase: LiveUpload["phase"]) {
      if (!open) return;
      const now = Date.now();
      uploads = uploads.map((upload) => upload.id === id ? { ...upload, receivedBytes, phase } : upload);
      // Progress events can be very frequent; repaint at most ~8 times a second.
      if (now - lastPublish > 120 || phase !== "staging") { lastPublish = now; publish(); }
    },
    /** The server accepted the file. */
    finish() {
      if (!remove()) return;
      finished = [{ id, fileName, totalBytes, startedAt, completedAt: Date.now() }, ...finished].slice(0, MAX_FINISHED);
      publish();
    },
    /** Stopped without completing; the queue record (if any) carries what happens next. */
    end() {
      if (remove()) publish();
    },
  };
}
