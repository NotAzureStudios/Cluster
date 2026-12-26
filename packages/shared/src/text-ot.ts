/**
 * Plain-text operational transform for live note editing.
 *
 * An operation walks the document from start to end:
 *   n > 0     keep n characters
 *   n < 0     delete -n characters
 *   "text"    insert text
 * Two people editing at once each send an operation against the version they
 * saw; transform() rewrites one to apply after the other so both end up with
 * the same text.
 */
export type TextOp = Array<number | string>;

const isRetain = (c: number | string): c is number => typeof c === "number" && c > 0;
const isDelete = (c: number | string): c is number => typeof c === "number" && c < 0;
const isInsert = (c: number | string): c is string => typeof c === "string";

function push(op: TextOp, c: number | string) {
  if (c === 0 || c === "") return;
  const last = op[op.length - 1];
  if (op.length && typeof c === "number" && typeof last === "number" && (c > 0) === (last > 0)) op[op.length - 1] = last + c;
  else if (op.length && isInsert(c) && isInsert(last)) op[op.length - 1] = last + c;
  else if (op.length && isInsert(c) && isDelete(last)) {
    // Keep inserts before deletes at the same spot so equal ops look equal.
    const prior = op[op.length - 2];
    if (op.length > 1 && isInsert(prior)) op[op.length - 2] = prior + c;
    else op.splice(op.length - 1, 0, c);
  } else op.push(c);
}

/** Length of the document this operation applies to, and the one it produces. */
export function textOpLengths(op: TextOp) {
  let base = 0;
  let target = 0;
  for (const c of op) {
    if (isRetain(c)) { base += c; target += c; }
    else if (isDelete(c)) base -= c;
    else target += c.length;
  }
  return { base, target };
}

export function isTextOp(value: unknown): value is TextOp {
  return Array.isArray(value) && value.length <= 10_000 && value.every((c) => (typeof c === "number" && Number.isInteger(c) && c !== 0) || (typeof c === "string" && c.length > 0));
}

export function applyTextOp(doc: string, op: TextOp): string {
  if (textOpLengths(op).base !== doc.length) throw new Error("TEXT_OP_LENGTH_MISMATCH");
  let index = 0;
  let out = "";
  for (const c of op) {
    if (isRetain(c)) { out += doc.slice(index, index + c); index += c; }
    else if (isDelete(c)) index -= c;
    else out += c;
  }
  return out;
}

/** Turn a before/after pair into an operation (one changed span). */
export function diffTextOp(before: string, after: string): TextOp {
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before[start] === after[start]) start += 1;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore -= 1; endAfter -= 1; }
  const op: TextOp = [];
  push(op, start);
  push(op, after.slice(start, endAfter));
  push(op, -(endBefore - start));
  push(op, before.length - endBefore);
  return op;
}

/** a then b, as one operation. */
export function composeTextOps(a: TextOp, b: TextOp): TextOp {
  if (textOpLengths(a).target !== textOpLengths(b).base) throw new Error("TEXT_OP_COMPOSE_MISMATCH");
  const out: TextOp = [];
  let i = 0, j = 0;
  let x: number | string | undefined = a[i++];
  let y: number | string | undefined = b[j++];
  while (x !== undefined || y !== undefined) {
    if (x !== undefined && isDelete(x)) { push(out, x); x = a[i++]; continue; }
    if (y !== undefined && isInsert(y)) { push(out, y); y = b[j++]; continue; }
    if (x === undefined || y === undefined) throw new Error("TEXT_OP_COMPOSE_SHORT");
    if (isRetain(x) && isRetain(y)) {
      const n = Math.min(x, y); push(out, n);
      x = x > n ? x - n : a[i++]; y = y > n ? y - n : b[j++];
    } else if (isInsert(x) && isDelete(y)) {
      const n = Math.min(x.length, -y);
      x = x.length > n ? x.slice(n) : a[i++]; y = -y > n ? y + n : b[j++];
    } else if (isInsert(x) && isRetain(y)) {
      const n = Math.min(x.length, y); push(out, x.slice(0, n));
      x = x.length > n ? x.slice(n) : a[i++]; y = y > n ? y - n : b[j++];
    } else if (isRetain(x) && isDelete(y)) {
      const n = Math.min(x, -y); push(out, -n);
      x = x > n ? x - n : a[i++]; y = -y > n ? y + n : b[j++];
    } else throw new Error("TEXT_OP_COMPOSE_INVALID");
  }
  return out;
}

/** a and b were made against the same text; return [a', b'] so a·b' = b·a'. */
export function transformTextOps(a: TextOp, b: TextOp): [TextOp, TextOp] {
  if (textOpLengths(a).base !== textOpLengths(b).base) throw new Error("TEXT_OP_TRANSFORM_MISMATCH");
  const a2: TextOp = [];
  const b2: TextOp = [];
  let i = 0, j = 0;
  let x: number | string | undefined = a[i++];
  let y: number | string | undefined = b[j++];
  while (x !== undefined || y !== undefined) {
    if (x !== undefined && isInsert(x)) { push(a2, x); push(b2, x.length); x = a[i++]; continue; }
    if (y !== undefined && isInsert(y)) { push(a2, y.length); push(b2, y); y = b[j++]; continue; }
    if (x === undefined || y === undefined) throw new Error("TEXT_OP_TRANSFORM_SHORT");
    if (isRetain(x) && isRetain(y)) {
      const n = Math.min(x, y); push(a2, n); push(b2, n);
      x = x > n ? x - n : a[i++]; y = y > n ? y - n : b[j++];
    } else if (isDelete(x) && isDelete(y)) {
      const n = Math.min(-x, -y);
      x = -x > n ? x + n : a[i++]; y = -y > n ? y + n : b[j++];
    } else if (isDelete(x) && isRetain(y)) {
      const n = Math.min(-x, y); push(a2, -n);
      x = -x > n ? x + n : a[i++]; y = y > n ? y - n : b[j++];
    } else if (isRetain(x) && isDelete(y)) {
      const n = Math.min(x, -y); push(b2, -n);
      x = x > n ? x - n : a[i++]; y = -y > n ? y + n : b[j++];
    } else throw new Error("TEXT_OP_TRANSFORM_INVALID");
  }
  return [a2, b2];
}

/** Where a caret at `index` ends up after op, so others' edits don't move yours. */
export function transformTextIndex(index: number, op: TextOp) {
  let position = 0;
  let result = index;
  for (const c of op) {
    if (isRetain(c)) { position += c; if (position > index) break; }
    else if (isInsert(c)) { if (position <= index) result += c.length; }
    else { if (position < index) result -= Math.min(-c, index - position); position += -c; }
  }
  return Math.max(0, result);
}

/** Where a position lands after an operation. `after` puts it past text inserted exactly there. */
export function mapTextOffset(op: TextOp, offset: number, after = false) {
  let read = 0, out = 0;
  for (const c of op) {
    if (typeof c === "string") { if (read < offset || (read === offset && after)) out += c.length; else break; continue; }
    if (read > offset || (read === offset && c > 0)) break;
    if (c > 0) { const kept = Math.min(c, offset - read); out += kept; read += c; if (read > offset) break; }
    else read -= c;
  }
  return out;
}

/** Like diffTextOp, but unchanged lines between two changes stay unchanged. */
export function diffTextOpByLine(before: string, after: string): TextOp {
  const a = before.split(/(?<=\n)/), b = after.split(/(?<=\n)/);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start += 1;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const rows = endA - start, columns = endB - start;
  if (rows * columns > 4_000_000) return diffTextOp(before, after);
  // Longest run of shared lines, filled from the end.
  const width = columns + 1;
  const shared = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) for (let j = columns - 1; j >= 0; j -= 1)
    shared[i * width + j] = a[start + i] === b[start + j] ? shared[(i + 1) * width + j + 1] + 1 : Math.max(shared[(i + 1) * width + j], shared[i * width + j + 1]);
  const op: TextOp = [];
  const add = (part: TextOp) => { for (const entry of part) push(op, entry); };
  let i = 0, j = 0, fromA = 0, fromB = 0;
  const change = () => add(diffTextOp(a.slice(start + fromA, start + i).join(""), b.slice(start + fromB, start + j).join("")));
  push(op, a.slice(0, start).join("").length);
  while (i < rows && j < columns) {
    if (a[start + i] === b[start + j]) { change(); push(op, a[start + i].length); i += 1; j += 1; fromA = i; fromB = j; }
    else if (shared[(i + 1) * width + j] >= shared[i * width + j + 1]) i += 1;
    else j += 1;
  }
  i = rows; j = columns; change();
  push(op, a.slice(endA).join("").length);
  return op;
}

/** `op` was made against `base`, which has since become `now`: the same edit against `now`. */
export function rebaseTextOp(base: string, op: TextOp, now: string): TextOp {
  return base === now ? op : transformTextOps(op, diffTextOpByLine(base, now))[0];
}
