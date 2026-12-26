import { api, mutateApi } from "../../core/api";

export type NoteAnchor = { kind?: string; ids?: string[]; label?: string; quote?: string; start?: number; end?: number };
export type NoteComment = {
  id: string; author: string; authorId: string | null; outside: boolean; mine: boolean; body: string; createdAt: string; revision: number; deleted: boolean;
  resolved: boolean; anchor: NoteAnchor; assignee: { id: string | null; name: string } | null;
};
export type NoteThread = NoteComment & { replies: NoteComment[] };
export type NewComment = { body: string; anchor?: NoteAnchor | null; parentId?: string | null; mentionedUserIds?: string[]; assigneeId?: string | null };
/** Where a note's comments come from: the studio, or a share opened from outside. */
export type CommentStore = {
  list: () => Promise<NoteThread[]>;
  add: (input: NewComment) => Promise<unknown>;
  edit: (comment: NoteComment, body: string) => Promise<unknown>;
  resolve: (thread: NoteThread, resolved: boolean) => Promise<unknown>;
  remove: (comment: NoteComment) => Promise<unknown>;
  assign?: (thread: NoteThread, userId: string | null) => Promise<unknown>;
  anchors: () => Promise<{ seq: number; anchors: Record<string, [number, number]> }>;
};

const nameOf = (user: any) => user?.preferredName || user?.displayName || user?.username || "Someone";

export function studioComments(noteId: string, me: () => string | null): CommentStore {
  const read = (row: any): NoteComment => ({
    id: row.id, author: row.deletedAt ? "" : row.guestName || nameOf(row.user), authorId: row.userId, outside: Boolean(row.guestName), mine: Boolean(row.userId && row.userId === me()), body: row.body, createdAt: row.createdAt, revision: row.revision,
    deleted: Boolean(row.deletedAt), resolved: row.resolved, anchor: row.anchor || {}, assignee: row.assignee ? { id: row.assigneeId, name: nameOf(row.assignee) } : null,
  });
  const patch = (comment: NoteComment, change: object) => api(`/api/entity-comments/${encodeURIComponent(comment.id)}`, { method: "PATCH", body: JSON.stringify({ ...change, expectedRevision: comment.revision }) });
  return {
    async list() {
      const threads: NoteThread[] = [];
      let cursor: string | null = null;
      do {
        const page: { items: any[]; nextCursor: string | null } = await api(`/api/entity-comments?${new URLSearchParams({ entityType: "library", entityId: noteId, limit: "50", replies: "true", ...(cursor ? { cursor } : {}) })}`);
        threads.push(...page.items.map((row) => ({ ...read(row), replies: (row.replies || []).map(read) })));
        cursor = page.nextCursor;
      } while (cursor && threads.length < 1000);
      return threads;
    },
    add: ({ body, anchor, parentId, mentionedUserIds, assigneeId }) => mutateApi("/api/entity-comments", { method: "POST", label: "Comment on a note", dedupeKey: crypto.randomUUID(), entityType: "comment", body: { entityType: "library", entityId: noteId, body, parentCommentId: parentId || null, mentionedUserIds: mentionedUserIds || [], ...(assigneeId ? { assigneeId } : {}), ...(anchor ? { anchor } : {}) } }),
    edit: (comment, body) => patch(comment, { body }),
    resolve: (thread, resolved) => patch(thread, { resolved }),
    assign: (thread, assigneeId) => patch(thread, { assigneeId }),
    remove: (comment) => api(`/api/entity-comments/${encodeURIComponent(comment.id)}?expectedRevision=${comment.revision}`, { method: "DELETE" }),
    anchors: () => api(`/api/library/${encodeURIComponent(noteId)}/live/anchors`),
  };
}

export function outsideComments(base: string): CommentStore {
  const read = (row: any): NoteComment => ({ ...row, authorId: null, deleted: Boolean(row.deletedAt), assignee: row.assignee ? { id: null, name: row.assignee } : null });
  const patch = (comment: NoteComment, change: object) => api(`${base}/comments/${encodeURIComponent(comment.id)}`, { method: "PATCH", body: JSON.stringify(change) });
  return {
    list: async () => (await api<{ items: any[] }>(`${base}/comments`)).items.map((row) => ({ ...read(row), replies: row.replies.map(read) })),
    add: ({ body, anchor, parentId }) => api(`${base}/comments`, { method: "POST", body: JSON.stringify({ body, ...(parentId ? { parentCommentId: parentId } : {}), ...(anchor ? { anchor } : {}) }) }),
    edit: (comment, body) => patch(comment, { body }),
    resolve: (thread, resolved) => patch(thread, { resolved }),
    remove: (comment) => patch(comment, { remove: true }),
    anchors: () => api(`${base}/live/anchors`),
  };
}
