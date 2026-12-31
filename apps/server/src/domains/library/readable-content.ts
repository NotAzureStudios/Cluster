import { parseDeckDocument, type DeckDocument } from "@cluster/shared";
import { whiteboardPreview } from "./library-object-preview.js";

/** Slides only: hidden slides and speaker notes stay with the studio. */
export const readableDeck = (deck: DeckDocument): DeckDocument => ({ ...deck, slides: deck.slides.filter((slide) => !slide.hidden).map((slide) => ({ ...slide, notes: "" })) });

/** What someone who can only read sees of a deck, board, whiteboard or grid. */
export async function readableContent({ prisma, gridLive }: { prisma: any; gridLive: any }, item: any): Promise<Record<string, unknown>> {
  if (item.type === "deck") return { deck: readableDeck(parseDeckDocument(item.body)) };
  if (item.type === "grid") return { grid: (await gridLive.read(item.id))?.doc || null };
  if (item.type === "whiteboard") {
    const board = await prisma.whiteboard.findUnique({ where: { id: item.originRef || "" }, select: { elements: true, backgroundColor: true } });
    return { whiteboard: board ? whiteboardPreview(board, true) : null };
  }
  if (item.type === "board") {
    const board = await prisma.board.findFirst({ where: { id: item.originRef || "", archived: false }, select: { lists: { where: { archived: false }, orderBy: { position: "asc" }, select: { id: true, title: true, color: true, isDone: true,
      cards: { where: { archived: false }, orderBy: { position: "asc" }, take: 500, select: { id: true, title: true, description: true, dueDate: true, priority: true, coverColor: true, completedAt: true, checklistItems: { select: { completed: true } } } } } } } });
    return { board: board ? board.lists.map((list: any) => ({ id: list.id, title: list.title, color: list.color, cards: list.cards.map((card: any) => ({
      id: card.id, title: card.title, description: card.description || "", dueDate: card.dueDate, priority: card.priority, color: card.coverColor, done: Boolean(card.completedAt || list.isDone),
      checklist: [card.checklistItems.filter((entry: any) => entry.completed).length, card.checklistItems.length],
    })) })) : null };
  }
  return {};
}
