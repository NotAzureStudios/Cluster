import type { OfflineMutationRecord } from "../../core/offline-storage";
import type { Card, User } from "../application/application-models";

type WaitingRow = Pick<OfflineMutationRecord, "id" | "path" | "method" | "body" | "createdAt">;

/** Added on this device and not on the server yet, so nothing can point at it. */
export const isWaitingItem = (item: { id: string }) => item.id.startsWith("offline-");

/** The card as it'll be once the ticks and comments waiting on this device are sent. */
export function withWaitingCardWork(card: Card, rows: WaitingRow[], me: User): Card {
  let checklistItems = card.checklistItems.filter((item) => !isWaitingItem(item));
  let comments = card.comments.filter((comment) => !isWaitingItem(comment));
  for (const row of rows) {
    const body = (row.body || {}) as { text?: string; body?: string; completed?: boolean };
    const itemId = /^\/api\/checklist\/([^/]+)$/.exec(row.path)?.[1];
    if (itemId && row.method === "DELETE") checklistItems = checklistItems.filter((item) => item.id !== itemId);
    else if (itemId) checklistItems = checklistItems.map((item) => item.id === itemId ? { ...item, completed: Boolean(body.completed) } : item);
    else if (row.path.endsWith("/checklist")) checklistItems = [...checklistItems, { id: row.id, text: body.text || "", completed: false } as Card["checklistItems"][number]];
    else if (row.path.endsWith("/comments")) comments = [{ id: row.id, body: body.body || "", createdAt: new Date(row.createdAt).toISOString(), user: me } as Card["comments"][number], ...comments];
  }
  return { ...card, checklistItems, comments };
}
