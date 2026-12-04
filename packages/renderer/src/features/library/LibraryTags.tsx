import type { CSSProperties } from "react";
import { useLibraryTagColors } from "./library-tag-colors";

/** Colored dots for an item's colored tags (uncolored tags stay out of the way). */
export function LibraryTagDots({ tags }: { tags?: string[] | null }) {
  const colors = useLibraryTagColors();
  const colored = (tags || []).filter((tag) => colors[tag]).slice(0, 4);
  if (!colored.length) return null;
  return <span className="lib-tag-dots" title={colored.join(", ")}>{colored.map((tag) => <i key={tag} style={{ background: colors[tag] }} />)}</span>;
}

export function LibraryTagFilterChips({ tags, active, onPick }: { tags: Array<[string, number]>; active: string; onPick: (tag: string) => void }) {
  const colors = useLibraryTagColors();
  return <span className="lib-tag-filter" role="group" aria-label="Filter by tag">{tags.map(([tag, count]) => <button key={tag} type="button" aria-pressed={active === tag} style={colors[tag] ? { "--tag-color": colors[tag] } as CSSProperties : undefined} onClick={() => onPick(tag)}><i />{tag}<small>{count}</small></button>)}</span>;
}
