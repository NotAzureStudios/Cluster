// Compact previews of Cluster's own Library objects (boards, whiteboards,
// forms), small enough to draw on a card: no card bodies, no form answers.

type Shape = { k: "rect" | "ellipse" | "diamond"; x: number; y: number; w: number; h: number; fill?: string; stroke?: string; text?: string; textColor?: string };
type Line = { k: "line"; x1: number; y1: number; x2: number; y2: number; stroke?: string; arrow?: boolean };
type Path = { k: "path"; points: number[]; stroke?: string };
export type WhiteboardPreview = { kind: "whiteboard"; background: string; bounds: [number, number, number, number]; elements: Array<Shape | Line | Path>; count: number };
export type BoardPreview = { kind: "board"; columns: Array<{ title: string; color: string | null; count: number; cards: Array<{ title: string; color: string | null }> }>; cardCount: number };
export type FormPreview = { kind: "form"; questions: Array<{ label: string; type: string; required: boolean }>; questionCount: number; submissionCount: number; status: string };

const color = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$/i.test(value.trim()) ? value.trim() : undefined;
const num = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : 0; };
const short = (value: unknown, max = 48) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Small enough for a card by default; `full` keeps every element, stroke and word. */
export function whiteboardPreview(board: { elements: string; backgroundColor?: string | null }, full = false): WhiteboardPreview {
  let raw: any[] = [];
  try { raw = JSON.parse(board.elements || "[]"); } catch { raw = []; }
  if (!Array.isArray(raw)) raw = [];
  const elements: WhiteboardPreview["elements"] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
  for (const element of raw.slice(0, full ? 5000 : 400)) {
    if (!element || typeof element !== "object") continue;
    const type = String(element.type || "");
    if (type === "line" || type === "arrow") {
      const line: Line = { k: "line", x1: num(element.x1), y1: num(element.y1), x2: num(element.x2), y2: num(element.y2), stroke: color(element.stroke), arrow: type === "arrow" };
      grow(line.x1, line.y1); grow(line.x2, line.y2); elements.push(line);
    } else if (type === "path") {
      const points: any[] = Array.isArray(element.points) ? element.points : [];
      const step = Math.max(1, Math.ceil(points.length / (full ? 800 : 40)));
      const flat: number[] = [];
      for (let index = 0; index < points.length; index += step) { const x = num(points[index]?.x), y = num(points[index]?.y); flat.push(x, y); grow(x, y); }
      if (flat.length >= 4) elements.push({ k: "path", points: flat, stroke: color(element.stroke) });
    } else if (Number.isFinite(Number(element.x)) && Number.isFinite(Number(element.y))) {
      const w = Math.max(4, num(element.width) || 120), h = Math.max(4, num(element.height) || 60);
      const shape: Shape = { k: type === "ellipse" || type === "cloud" ? "ellipse" : type === "diamond" ? "diamond" : "rect", x: num(element.x), y: num(element.y), w, h,
        fill: color(element.fill) || (type === "text" ? undefined : type === "image" ? "#64748b" : undefined), stroke: color(element.stroke),
        text: type === "frame" || type === "swimlane" ? undefined : (full ? String(element.title || element.text || element.alt || "").trim().slice(0, 2000) : short(String(element.title || element.text || element.alt || "").split("\n")[0], 32)) || undefined, textColor: color(element.textColor) };
      grow(shape.x, shape.y); grow(shape.x + w, shape.y + h); elements.push(shape);
    }
  }
  const bounds: [number, number, number, number] = Number.isFinite(minX) ? [minX, minY, Math.max(1, maxX - minX), Math.max(1, maxY - minY)] : [0, 0, 1800, 950];
  return { kind: "whiteboard", background: color(board.backgroundColor) || "#f8fafc", bounds, elements, count: raw.length };
}

export async function boardPreview(prisma: any, boardId: string): Promise<BoardPreview | null> {
  const board = await prisma.board.findUnique({ where: { id: boardId }, select: { lists: { where: { archived: false }, orderBy: { position: "asc" }, take: 8, select: { title: true, color: true, cards: { where: { archived: false }, orderBy: { position: "asc" }, select: { title: true, coverColor: true } } } } } });
  if (!board) return null;
  const columns = board.lists.map((list: any) => ({ title: short(list.title, 32), color: color(list.color) || null, count: list.cards.length, cards: list.cards.slice(0, 5).map((card: any) => ({ title: short(card.title, 40), color: color(card.coverColor) || null })) }));
  return { kind: "board", columns, cardCount: columns.reduce((sum: number, column: { count: number }) => sum + column.count, 0) };
}

export async function formPreview(prisma: any, formId: string): Promise<FormPreview | null> {
  const form = await prisma.studioForm.findUnique({ where: { id: formId }, select: { status: true, versions: { orderBy: { version: "desc" }, take: 1, select: { schemaJson: true } }, _count: { select: { submissions: true } } } });
  if (!form) return null;
  let fields: any[] = [];
  try { fields = JSON.parse(form.versions[0]?.schemaJson || "{}")?.fields || []; } catch { fields = []; }
  if (!Array.isArray(fields)) fields = [];
  return { kind: "form", questions: fields.slice(0, 6).map((field) => ({ label: short(field?.label, 60) || "Untitled question", type: short(field?.type, 24) || "text", required: Boolean(field?.required) })), questionCount: fields.length, submissionCount: Number(form._count?.submissions || 0), status: String(form.status || "draft") };
}
