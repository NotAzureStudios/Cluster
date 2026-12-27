import type { Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

// Pages while you write: the note shows where each Letter page ends, the
// way it prints, instead of one endless sheet. Nothing is added to the
// note itself; the gaps are drawn between blocks and measured from the
// page as laid out, so fonts, images and zoom are all taken into account.

/** One US Letter sheet at 96 dpi, with the page's own margins (see notes.css). */
export const NOTE_PAGE = { width: 816, height: 1056, top: 72, bottom: 96, gap: 24 } as const;
/** Writing room on one sheet, and the distance from one sheet's text to the next. */
export const NOTE_PAGE_CONTENT = NOTE_PAGE.height - NOTE_PAGE.top - NOTE_PAGE.bottom;
export const NOTE_PAGE_PERIOD = NOTE_PAGE.height + NOTE_PAGE.gap;

export type NotePageBreak = { pos: number; height: number; left: number; page: number };
type PageState = { set: DecorationSet; breaks: NotePageBreak[]; pages: number; on: boolean };
export type NotePageBlock = { pos: number; top: number; bottom: number; left: number };

const pagesKey = new PluginKey<PageState>("note-pages");
const LISTS = new Set(["bullet_list", "ordered_list"]);

/** Blocks that move to the next page as a whole. A long list breaks between its items. */
export function pageUnits(doc: PMNode) {
  const units: number[] = [];
  doc.forEach((node, offset) => {
    if (LISTS.has(node.type.name) && node.childCount > 1) node.forEach((_item, inner) => units.push(offset + 1 + inner));
    else units.push(offset);
  });
  return units;
}

/**
 * Where the pages break, from where each block sits with no gaps drawn
 * (in page pixels, from the top of the writing area). A block that would
 * run past the bottom of its page starts the next one, unless it is taller
 * than a whole page, which then runs on as it does in print.
 */
export function layoutPages(blocks: NotePageBlock[]) {
  const breaks: NotePageBreak[] = [];
  let shift = 0, end = 0;
  for (const block of blocks) {
    const top = block.top + shift, bottom = block.bottom + shift;
    const index = Math.max(0, Math.floor(top / NOTE_PAGE_PERIOD));
    const pageStart = index * NOTE_PAGE_PERIOD, pageEnd = pageStart + NOTE_PAGE_CONTENT;
    const inGap = top >= pageEnd - .5;
    const overflows = bottom > pageEnd + .5 && top > pageStart + 1 && block.bottom - block.top <= NOTE_PAGE_CONTENT;
    if (inGap || overflows) {
      const height = pageStart + NOTE_PAGE_PERIOD - top;
      breaks.push({ pos: block.pos, height, left: block.left, page: index + 2 });
      shift += height;
      end = Math.max(end, block.bottom + shift);
    } else end = Math.max(end, bottom);
  }
  return { breaks, pages: Math.max(1, Math.floor(Math.max(0, end - .5) / NOTE_PAGE_PERIOD) + 1) };
}

function gap(item: NotePageBreak) {
  return Decoration.widget(item.pos, () => {
    const element = document.createElement("div");
    element.className = "note-page-gap";
    element.contentEditable = "false";
    element.setAttribute("aria-hidden", "true");
    element.dataset.page = String(item.page);
    element.style.height = `${item.height}px`;
    element.style.setProperty("--gap-left", `${item.left}px`);
    // The band between sheets sits below the rest of this page and its bottom margin.
    element.style.setProperty("--gap-top", `${item.height - NOTE_PAGE.top - NOTE_PAGE.gap}px`);
    return element;
  }, { side: -1, ignoreSelection: true, key: `page-gap:${item.page}:${Math.round(item.height * 4)}:${Math.round(item.left)}` });
}

const sameBreaks = (a: NotePageBreak[], b: NotePageBreak[]) => a.length === b.length &&
  a.every((item, index) => item.pos === b[index].pos && Math.abs(item.height - b[index].height) < 1 && Math.abs(item.left - b[index].left) < 1);

/** Pages in the note as laid out now (1 when pages aren't shown, as on a phone). */
export function notePageCount(state: EditorState) {
  return pagesKey.getState(state)?.pages ?? 1;
}

/** Changes whenever a page gap moves, for anything placed beside the text. */
export function notePageSignature(state: EditorState) {
  const value = pagesKey.getState(state);
  return value ? value.breaks.map((item) => `${item.pos}:${Math.round(item.height)}`).join(",") : "";
}

class PageLayout {
  private frame = 0;
  private observer: ResizeObserver | null = null;
  constructor(private view: EditorView) {
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this.schedule());
      this.observer.observe(view.dom);
    }
    this.schedule();
  }
  update(view: EditorView, previous: EditorState) {
    this.view = view;
    if (view.state.doc !== previous.doc) this.schedule();
  }
  destroy() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
  }
  private schedule() {
    if (this.frame || typeof requestAnimationFrame === "undefined") return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.measure(); });
  }
  private measure() {
    const view = this.view;
    if ((view as any).isDestroyed) return;
    const dom = view.dom as HTMLElement;
    const sheet = dom.closest<HTMLElement>(".pj-notes__page");
    const box = dom.getBoundingClientRect();
    const cssWidth = parseFloat(getComputedStyle(dom).width) || 0;
    // CSS zoom scales what the screen shows; layout is worked out in page pixels.
    const scale = cssWidth > 0 && box.width > 0 ? box.width / cssWidth : 1;
    const sheetBox = sheet?.getBoundingClientRect();
    // Narrow screens keep one flowing page with smaller margins, so no breaks there.
    const on = Boolean(sheetBox && sheetBox.width / scale >= NOTE_PAGE.width - 1);
    let result: { breaks: NotePageBreak[]; pages: number } = { breaks: [], pages: 1 };
    if (on && sheetBox) {
      const drawn = Array.from(dom.querySelectorAll<HTMLElement>(".note-page-gap")).map((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, height: rect.height };
      });
      const blocks: NotePageBlock[] = [];
      for (const pos of pageUnits(view.state.doc)) {
        const element = view.nodeDOM(pos);
        if (!(element instanceof HTMLElement)) continue;
        const rect = element.getBoundingClientRect();
        if (!rect.height && !rect.width) continue;
        const above = drawn.reduce((sum, item) => item.top < rect.top ? sum + item.height : sum, 0);
        const top = (rect.top - box.top - above) / scale;
        blocks.push({ pos, top, bottom: top + rect.height / scale, left: (rect.left - sheetBox.left) / scale });
      }
      result = layoutPages(blocks);
    }
    const current = pagesKey.getState(view.state);
    if (current && current.on === on && current.pages === result.pages && sameBreaks(current.breaks, result.breaks)) return;
    view.dispatch(view.state.tr.setMeta(pagesKey, { ...result, on }).setMeta("addToHistory", false));
  }
}

export function notePages() {
  return new Plugin<PageState>({
    key: pagesKey,
    state: {
      init: () => ({ set: DecorationSet.empty, breaks: [], pages: 1, on: false }),
      apply(tr, value) {
        const next = tr.getMeta(pagesKey) as { breaks: NotePageBreak[]; pages: number; on: boolean } | undefined;
        if (next) return { set: DecorationSet.create(tr.doc, next.breaks.map(gap)), breaks: next.breaks, pages: next.pages, on: next.on };
        if (!tr.docChanged) return value;
        // Keep the gaps on their blocks until the page is measured again.
        return { ...value, set: value.set.map(tr.mapping, tr.doc), breaks: value.breaks.map((item) => ({ ...item, pos: tr.mapping.map(item.pos, -1) })) };
      },
    },
    props: {
      decorations: (state) => pagesKey.getState(state)?.set,
      // The last page is a whole sheet, like the ones before it, and no longer.
      attributes: (state): Record<string, string> => {
        const value = pagesKey.getState(state);
        return value?.on ? { style: `min-height: ${(value.pages - 1) * NOTE_PAGE_PERIOD + NOTE_PAGE_CONTENT}px; padding-bottom: 0` } : {};
      },
    },
    view: (view) => new PageLayout(view),
  });
}
