import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../../core/api";
import { colorShades, contrastRatio, describeColor, formatColor, normalizeHex, parseColorsFromText, readableTextColor, VALID_HEX, type ColorFormat } from "../../core/color";
import { showToast } from "../../core/toasts";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterMultiSelect } from "../../components/ClusterMultiSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { copyColor, invalidatePalettes, readCopyFormat, savePersonalColor, saveCopyFormat, type ColorPalette, type PaletteColor } from "./palette-store";

import "../notes/notes.css";
import "./palettes.css";

type Sync = "loading" | "saved" | "saving" | "error";
type EyeDropperResult = { sRGBHex: string };
type EyeDropperConstructor = new () => { open: () => Promise<EyeDropperResult> };
const FORMATS: Array<[ColorFormat, string]> = [["hex", "HEX"], ["rgb", "RGB"], ["hsl", "HSL"]];
const MAX_COLORS = 48;

function eyeDropper(): EyeDropperConstructor | null {
  return typeof window !== "undefined" && "EyeDropper" in window ? (window as unknown as { EyeDropper: EyeDropperConstructor }).EyeDropper : null;
}

/** A color palette opened full-window from the Library or a project. */
export function PaletteWindow({ id, closeLabel = "Back", onClose, onDelete }: {
  id: string; closeLabel?: string; onClose: () => void; onDelete?: () => void;
}) {
  return createPortal(<div id={`palette-window-${id}`} className="library-note-window palette-window" role="dialog" aria-modal="true" aria-label="Color palette">
    <PaletteEditor key={id} id={id} closeLabel={closeLabel} onClose={onClose} onDelete={onDelete} />
  </div>, document.body);
}

export function PaletteEditor({ id, closeLabel, onClose, onDelete }: { id: string; closeLabel: string; onClose: () => void; onDelete?: () => void }) {
  const [palette, setPalette] = useState<ColorPalette | null>(null);
  const [title, setTitle] = useState("");
  const [colors, setColors] = useState<PaletteColor[]>([]);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [format, setFormat] = useState<ColorFormat>(readCopyFormat);
  const [sync, setSync] = useState<Sync>("loading");
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [hexDraft, setHexDraft] = useState("");
  const [pasteDraft, setPasteDraft] = useState("");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const revision = useRef(0);
  const dirty = useRef(false);
  const timer = useRef<number | null>(null);
  const latest = useRef({ title, colors, projectIds });
  latest.current = { title, colors, projectIds };

  const canEdit = Boolean(palette?.canEdit);
  const studio = Boolean(palette?.palette.studio);
  const personal = Boolean(palette?.palette.personal);
  // Studio and personal palettes aren't assigned to projects.
  const unassigned = studio || personal;
  const current = colors[Math.min(selected, colors.length - 1)] || null;

  function adopt(next: ColorPalette) {
    setPalette(next);
    setTitle(next.title || "");
    setColors(next.palette.colors);
    setProjectIds(next.palette.projectIds);
    revision.current = Number(next.revision || 0);
    dirty.current = false;
    setSync("saved");
  }

  useEffect(() => {
    let live = true;
    api<{ palette: ColorPalette }>(`/api/library/palettes/${encodeURIComponent(id)}`)
      .then((result) => { if (live) adopt(result.palette); })
      .catch((reason) => { if (live) { setSync("error"); setError(reason instanceof Error ? reason.message : "The palette didn't load."); } });
    return () => { live = false; };
  }, [id]);

  useEffect(() => {
    if (!palette || unassigned) return;
    let live = true;
    api<Array<{ id: string; name: string }>>("/api/projects").then((list) => { if (live) setProjects(list.map(({ id: projectId, name }) => ({ id: projectId, name }))); }).catch(() => undefined);
    return () => { live = false; };
  }, [palette?.id, unassigned]);

  useEffect(() => { if (current) setHexDraft(current.hex); }, [current?.hex, selected]);

  // Save shortly after the last change, and once more when the window closes.
  async function save() {
    if (!dirty.current || !palette) return;
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null; }
    dirty.current = false;
    setSync("saving");
    const { title: nextTitle, colors: nextColors, projectIds: nextProjects } = latest.current;
    try {
      const result = await api<{ palette: ColorPalette }>(`/api/library/palettes/${encodeURIComponent(palette.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title: nextTitle.trim() || "Untitled palette", colors: nextColors, ...(unassigned ? {} : { projectIds: nextProjects }), expectedRevision: revision.current }),
      });
      revision.current = Number(result.palette.revision || 0);
      setPalette((existing) => existing ? { ...existing, ...result.palette } : result.palette);
      setSync(dirty.current ? "saving" : "saved");
      setError("");
      invalidatePalettes();
    } catch (reason) {
      const current = reason instanceof ApiError ? (reason.payload as { current?: ColorPalette } | undefined)?.current : undefined;
      if (reason instanceof ApiError && reason.status === 409 && current) {
        adopt({ ...current, canEdit: palette.canEdit });
        showToast({ tone: "warning", title: "Someone else changed this palette", message: "Their version is showing now.", duration: 5000 });
        return;
      }
      dirty.current = true;
      setSync("error");
      setError(reason instanceof Error ? reason.message : "The palette wasn't saved.");
    }
  }

  function schedule() {
    dirty.current = true;
    setSync("saving");
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void save(); }, 600);
  }

  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); if (dirty.current) void save(); }, []);

  function close() { void save(); onClose(); }

  function changeColors(next: PaletteColor[], select?: number) {
    setColors(next.slice(0, MAX_COLORS));
    if (select !== undefined) setSelected(Math.max(0, Math.min(select, next.length - 1)));
    schedule();
  }

  function addColors(hexes: string[]) {
    if (!canEdit) return;
    const room = MAX_COLORS - colors.length;
    if (room <= 0) { showToast({ tone: "warning", title: `A palette holds up to ${MAX_COLORS} colors`, duration: 3000 }); return; }
    const existing = new Set(colors.map((color) => color.hex));
    const fresh = hexes.map((hex) => normalizeHex(hex)).filter((hex, index, all) => VALID_HEX.test(hex) && all.indexOf(hex) === index && !existing.has(hex)).slice(0, room);
    if (!fresh.length) {
      const already = colors.findIndex((color) => hexes.some((hex) => normalizeHex(hex) === color.hex));
      if (already >= 0) { setSelected(already); showToast({ tone: "info", title: "That color is already in the palette", duration: 2400 }); }
      return;
    }
    changeColors([...colors, ...fresh.map((hex) => ({ hex, name: "" }))], colors.length);
  }

  function updateCurrent(patch: Partial<PaletteColor>) {
    if (!current || !canEdit) return;
    changeColors(colors.map((color, index) => index === selected ? { ...color, ...patch } : color));
  }

  function removeCurrent() {
    if (!current || !canEdit) return;
    changeColors(colors.filter((_, index) => index !== selected), Math.max(0, selected - 1));
  }

  function move(from: number, to: number) {
    if (!canEdit || from === to || to < 0 || to >= colors.length) return;
    const next = [...colors];
    const [color] = next.splice(from, 1);
    next.splice(to, 0, color);
    changeColors(next, to);
  }

  async function pick() {
    const Dropper = eyeDropper();
    if (!Dropper || !canEdit) return;
    try { const result = await new Dropper().open(); addColors([result.sRGBHex]); } catch { /* the person closed the picker */ }
  }

  function pasteText(text: string) {
    const found = parseColorsFromText(text);
    if (!found.length) { showToast({ tone: "warning", title: "No color codes found", message: "Paste HEX, RGB or HSL codes, like #2563eb.", duration: 4000 }); return; }
    addColors(found);
    setPasteDraft("");
  }

  // Pasting codes anywhere outside a text box adds them.
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null;
      if (!canEdit || target?.closest("input, textarea, [contenteditable='true']")) return;
      const text = event.clipboardData?.getData("text") || "";
      if (parseColorsFromText(text).length) { event.preventDefault(); pasteText(text); }
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !(event.target as HTMLElement | null)?.closest("input, textarea, [role='listbox'], [role='dialog'] [role='dialog']")) close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function chooseFormat(next: ColorFormat) { setFormat(next); saveCopyFormat(next); }

  async function remove() {
    if (!palette || !onDelete) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try {
      await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: [palette.id], action: "trash", expectedRevisions: { [palette.id]: revision.current } }) });
      invalidatePalettes();
      onDelete();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The palette was not moved to Trash."); setConfirmDelete(false); }
  }

  const shades = useMemo(() => current ? colorShades(current.hex) : [], [current?.hex]);
  const projectOptions = useMemo(() => projects.map((project) => ({ value: project.id, label: project.name })), [projects]);
  const syncLabel = sync === "loading" ? "Loading…" : sync === "saving" ? "Saving…" : sync === "error" ? "Not saved" : canEdit ? "Saved" : "View only";

  return <article className="pj-notes__doc palette-editor">
    <header className="pj-notes__bar">
      <ClusterIconButton size="compact" className="pj-notes__back" label={closeLabel} onClick={close}><ClusterIcon name="chevron-left" /></ClusterIconButton>
      <div className="pj-notes__title">{palette ? <ClusterTextInput value={title} readOnly={!canEdit} onChange={(event) => { setTitle(event.target.value); schedule(); }} placeholder="Untitled palette" aria-label="Palette name" /> : null}</div>
      {studio ? <span className="palette-editor__badge">Studio palette</span> : personal ? <span className="palette-editor__badge">Only you</span> : null}
      <span className="pj-notes__state" data-state={sync === "saved" ? "live" : sync === "saving" ? "sending" : sync}>{syncLabel}</span>
      <div className="palette-editor__formats" role="radiogroup" aria-label="Copy color codes as">
        {FORMATS.map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={format === value} onClick={() => chooseFormat(value)}>{label}</button>)}
      </div>
      {canEdit && onDelete && palette && !unassigned ? <ClusterButton size="compact" variant={confirmDelete ? "danger" : "quiet"} onClick={() => void remove()} onBlur={() => setConfirmDelete(false)} aria-label="Move palette to Trash">{confirmDelete ? "Move to Trash?" : <ClusterIcon name="trash" />}</ClusterButton> : null}
    </header>
    {error ? <p className="palette-editor__error" role="alert">{error}</p> : null}
    {palette ? <div className="palette-editor__body">
      <section className="palette-editor__colors" aria-label="Colors">
        <ol className="palette-editor__grid">
          {colors.map((color, index) => <li key={`${color.hex}-${index}`} className="palette-editor__chip" data-selected={index === selected || undefined}
            draggable={canEdit} onDragStart={() => setDragIndex(index)} onDragOver={(event) => { if (dragIndex !== null) event.preventDefault(); }}
            onDrop={(event) => { event.preventDefault(); if (dragIndex !== null) move(dragIndex, index); setDragIndex(null); }} onDragEnd={() => setDragIndex(null)}>
            <button type="button" className="palette-editor__swatch" style={{ background: color.hex, color: readableTextColor(color.hex) } as CSSProperties}
              aria-pressed={index === selected} aria-label={`${color.name || describeColor(color.hex)} ${color.hex}`} onClick={() => setSelected(index)}>
              <span>{formatColor(color.hex, format)}</span>
            </button>
            <div className="palette-editor__chip-meta">
              <span title={color.name || describeColor(color.hex)}>{color.name || describeColor(color.hex)}</span>
              <button type="button" title={`Copy ${formatColor(color.hex, format)}`} aria-label={`Copy ${formatColor(color.hex, format)}`} onClick={() => void copyColor(color.hex, format)}><ClusterIcon name="copy" /></button>
            </div>
          </li>)}
          {canEdit && colors.length < MAX_COLORS ? <li className="palette-editor__add">
            <label title="Choose a color to add">
              <input type="color" aria-label="Add a color" defaultValue={current?.hex || "#2563eb"} onChange={(event) => { event.currentTarget.dataset.value = event.target.value; }}
                onBlur={(event) => { const value = event.currentTarget.dataset.value; if (value) { addColors([value]); delete event.currentTarget.dataset.value; } }} />
              <ClusterIcon name="plus" /><span>Add color</span>
            </label>
          </li> : null}
        </ol>
        {!colors.length ? <p className="palette-editor__empty">No colors yet. Add one with the picker, or paste color codes.</p> : null}
        {canEdit ? <div className="palette-editor__paste">
          <ClusterTextInput value={pasteDraft} placeholder="Paste codes, like #2563eb, rgb(22 163 74) or hsl(271 81% 56%)" aria-label="Paste color codes"
            onChange={(event) => setPasteDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); pasteText(pasteDraft); } }}
            onPaste={(event) => { const text = event.clipboardData.getData("text"); if (parseColorsFromText(text).length > 1) { event.preventDefault(); pasteText(text); } }} />
          <ClusterButton size="compact" variant="secondary" disabled={!pasteDraft.trim()} onClick={() => pasteText(pasteDraft)}>Add codes</ClusterButton>
          {eyeDropper() ? <ClusterButton size="compact" variant="quiet" onClick={() => void pick()} aria-label="Pick a color from the screen"><ClusterIcon name="eyedropper" />Pick from screen</ClusterButton> : null}
        </div> : null}
        {personal ? <p className="palette-editor__note">Only you can see this palette. Save colors to it from any color picker, or from the shades of another palette.</p> : !studio ? <div className="palette-editor__projects">
          <small>Projects</small>
          {canEdit ? <ClusterMultiSelect values={projectIds} options={projectOptions} ariaLabel="Projects this palette is assigned to" placeholder="Not assigned to a project" searchPlaceholder="Search projects"
            onChange={(next) => { setProjectIds(next); schedule(); }} />
            : <span>{projectIds.map((projectId) => projects.find((project) => project.id === projectId)?.name).filter(Boolean).join(", ") || "Not assigned to a project"}</span>}
        </div> : <p className="palette-editor__note">Everyone in the studio sees this palette in every color picker.</p>}
      </section>
      {current ? <aside className="palette-editor__detail" aria-label="Selected color">
        <div className="palette-editor__preview" style={{ background: current.hex, color: readableTextColor(current.hex) }}>
          <strong>{current.name || describeColor(current.hex)}</strong>
          <span>{formatColor(current.hex, format)}</span>
        </div>
        <div className="palette-editor__fields">
          <ClusterTextInput value={current.name} readOnly={!canEdit} placeholder={describeColor(current.hex)} aria-label="Color name" maxLength={60} onChange={(event) => updateCurrent({ name: event.target.value })} />
          <div className="palette-editor__hex">
            <input type="color" value={current.hex} disabled={!canEdit} aria-label="Change this color" onChange={(event) => updateCurrent({ hex: normalizeHex(event.target.value) })} />
            <ClusterTextInput value={hexDraft} readOnly={!canEdit} aria-label="Color code" spellCheck={false} onChange={(event) => setHexDraft(event.target.value)}
              onBlur={() => { const [hex] = parseColorsFromText(hexDraft.includes("#") || hexDraft.includes("(") ? hexDraft : `#${hexDraft}`, 1); if (hex) updateCurrent({ hex }); else setHexDraft(current.hex); }}
              onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
          </div>
        </div>
        <ul className="palette-editor__codes">
          {FORMATS.map(([value, label]) => <li key={value}>
            <small>{label}</small><code>{formatColor(current.hex, value)}</code>
            <button type="button" aria-label={`Copy ${label}`} title={`Copy ${label}`} onClick={() => void copyColor(current.hex, value)}><ClusterIcon name="copy" /></button>
          </li>)}
        </ul>
        <div className="palette-editor__shades">
          <small>Shades <span>Click to copy{canEdit ? ", or add one to the palette" : personal ? "" : ", or save one to your palette"}</span></small>
          <ol>
            {shades.map((shade) => <li key={shade.step} data-base={shade.base || undefined}>
              <button type="button" style={{ background: shade.hex, color: readableTextColor(shade.hex) }} title={`${shade.step} · ${formatColor(shade.hex, format)}`} aria-label={`Copy shade ${shade.step}, ${formatColor(shade.hex, format)}`} onClick={() => void copyColor(shade.hex, format)}>
                <span>{shade.step}</span>
              </button>
              {canEdit && !shade.base ? <button type="button" className="palette-editor__shade-add" aria-label={`Add shade ${shade.step} to the palette`} title="Add to palette" onClick={() => addColors([shade.hex])}><ClusterIcon name="plus" /></button>
                : !canEdit && !personal ? <button type="button" className="palette-editor__shade-add" aria-label={`Save shade ${shade.step} to my palette`} title="Save to my palette" onClick={() => void savePersonalColor(shade.hex)}><ClusterIcon name="plus" /></button> : null}
            </li>)}
          </ol>
        </div>
        <div className="palette-editor__contrast">
          <small>Contrast</small>
          {[["#ffffff", "White text"], ["#000000", "Black text"]].map(([text, label]) => {
            const ratio = contrastRatio(current.hex, text);
            return <span key={text} style={{ background: current.hex, color: text }} title={`${label}: ${ratio.toFixed(2)} to 1`}>
              Aa <b>{ratio.toFixed(1)}</b> <em>{ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "Large text" : "Low"}</em>
            </span>;
          })}
        </div>
        {canEdit ? <div className="palette-editor__actions">
          <ClusterIconButton size="compact" label="Move left" disabled={selected === 0} onClick={() => move(selected, selected - 1)}><ClusterIcon name="chevron-left" /></ClusterIconButton>
          <ClusterIconButton size="compact" label="Move right" disabled={selected >= colors.length - 1} onClick={() => move(selected, selected + 1)}><ClusterIcon name="chevron-right" /></ClusterIconButton>
          <ClusterButton size="compact" variant="quiet" onClick={removeCurrent}><ClusterIcon name="trash" />Remove color</ClusterButton>
        </div> : null}
        {!personal ? <ClusterButton size="compact" variant="quiet" className="palette-editor__save-mine" onClick={() => void savePersonalColor(current.hex, current.name)}><ClusterIcon name="plus" />Save to my palette</ClusterButton> : null}
      </aside> : null}
    </div> : sync === "loading" ? <p className="palette-editor__empty">Loading palette…</p> : null}
  </article>;
}
