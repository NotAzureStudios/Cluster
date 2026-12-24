/* Reading a diff and laying out history. Plain functions, so tests can run them. */

export type DiffLine = { kind: "add" | "del" | "same" | "hunk"; old: number | null; new: number | null; text: string };

export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let before = 0, after = 0, inside = false;
  for (const text of patch.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(text);
    if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]); inside = true; lines.push({ kind: "hunk", old: null, new: null, text: hunk[3].trim() }); continue; }
    if (!inside || text.startsWith("\\")) continue;
    if (text.startsWith("+")) lines.push({ kind: "add", old: null, new: after++, text: text.slice(1) });
    else if (text.startsWith("-")) lines.push({ kind: "del", old: before++, new: null, text: text.slice(1) });
    else lines.push({ kind: "same", old: before++, new: after++, text: text.slice(1) });
  }
  return lines;
}

export type GraphRow = { column: number; before: Array<string | null>; after: Array<string | null>; parents: string[] };
/** Which column each commit sits in, and which columns carry on past it. */
export function commitGraph(commits: Array<{ revision: string; parents: string[] }>): GraphRow[] {
  let lanes: Array<string | null> = [];
  return commits.map((commit) => {
    const before = [...lanes];
    let column = lanes.indexOf(commit.revision);
    if (column < 0) { column = lanes.indexOf(null); if (column < 0) column = lanes.length; }
    const after = lanes.map((lane) => lane === commit.revision ? null : lane);
    commit.parents.forEach((parent, index) => {
      const already = after.indexOf(parent);
      // Lines that meet carry on in the leftmost column, so the main one stays straight.
      if (already >= 0 && (index > 0 || already < column)) return;
      if (already >= 0) after[already] = null;
      if (index === 0) { after[column] = parent; return; }
      const free = after.findIndex((lane, at) => lane === null && at !== column && !before[at]);
      after[free < 0 ? Math.max(after.length, column + 1) : free] = parent;
    });
    for (let index = 0; index < after.length; index += 1) after[index] ??= null;
    while (after.length && after[after.length - 1] === null) after.pop();
    lanes = after;
    return { column, before, after, parents: commit.parents };
  });
}
