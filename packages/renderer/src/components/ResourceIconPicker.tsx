import { useEffect, useRef, useState } from "react";
import { SUGGESTED_ICONS, iconLabel, libraryIconId, loadIconIndex } from "../core/icon-library";
import { ClusterButton } from "./ClusterButton";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterSearchField } from "./ClusterSearchField";
import { ResourceIdentityMark } from "./ResourceIdentityMark";
import "./resource-icon-picker.css";

const RESULTS = 120;

/** Every icon in one place: suggestions first, then any icon or brand that matches the search. */
export function IconPickerPanel({ value, onChange, onUpload, disabled, autoFocus = false }: {
  value?: string | null;
  onChange: (id: string) => void;
  onUpload?: (file: File) => Promise<void>;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [names, setNames] = useState<{ tabler: string[]; brands: string[] } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const needle = query.trim().toLowerCase();
  useEffect(() => {
    if (!needle || names) return;
    let live = true;
    void Promise.all([loadIconIndex("tabler"), loadIconIndex("simple-icons")])
      .then(([tabler, brands]) => { if (live) setNames({ tabler: tabler.names, brands: brands.names }); })
      .catch(() => { if (live) setError("Icons couldn't load. Check your connection."); });
    return () => { live = false; };
  }, [needle, names]);

  const slug = needle.replace(/\s+/g, "-");
  const rank = (list: string[]) => [...list.filter((name) => name.startsWith(slug)), ...list.filter((name) => !name.startsWith(slug) && name.includes(slug))];
  const suggested = needle ? SUGGESTED_ICONS.filter((icon) => icon.label.toLowerCase().includes(needle)) : SUGGESTED_ICONS;
  const shown = new Set(suggested.map((icon) => icon.id));
  const results = !needle || !names ? suggested : [
    ...suggested,
    ...rank(names.tabler).map((name) => libraryIconId("tabler", name)),
    ...rank(names.brands).map((name) => libraryIconId("simple-icons", name)),
  ].filter((entry) => typeof entry !== "string" || !shown.has(entry))
    .map((entry) => typeof entry === "string" ? { id: entry, label: iconLabel(entry) } : entry);

  return <div className="icon-picker">
    <ClusterSearchField aria-label="Find an icon" placeholder="Search icons and brands" autoFocus={autoFocus} value={query} onChange={(event) => setQuery(event.target.value)} onClear={() => setQuery("")} />
    <div className="icon-picker__grid" role="listbox" aria-label="Icons">
      {results.slice(0, RESULTS).map((icon) => <button type="button" role="option" key={icon.id} title={icon.label} aria-label={icon.label} aria-selected={value === icon.id} disabled={disabled} onClick={() => onChange(icon.id)}>
        <ResourceIdentityMark iconId={icon.id} label={icon.label} /><small>{icon.label}</small>
      </button>)}
      {needle && !names && !error ? <p className="icon-picker__note">Searching…</p> : null}
      {needle && names && !results.length ? <p className="icon-picker__note">No icons match “{query.trim()}”.</p> : null}
      {results.length > RESULTS ? <p className="icon-picker__note">{results.length - RESULTS} more. Keep typing to narrow it down.</p> : null}
    </div>
    {onUpload ? <label className="icon-picker__upload">
      <span>{uploading ? "Uploading…" : "Upload an image"}</span>
      <input type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled || uploading} onChange={async (event) => {
        const file = event.target.files?.[0]; if (!file) return;
        setUploading(true); setError("");
        try { await onUpload(file); } catch (caught) { setError(caught instanceof Error ? caught.message : "Upload failed."); } finally { setUploading(false); event.target.value = ""; }
      }} />
    </label> : null}
    {error ? <p role="alert" className="icon-picker__error">{error}</p> : null}
  </div>;
}

/** The current icon with a button that opens the picker; used for projects, departments, chats and folders. */
export function ResourceIconPicker({ value, onChange, onUpload, disabled, projectId, projectType, label }: {
  value?: string | null;
  onChange: (id: string | null) => void;
  onUpload?: (file: File) => Promise<void>;
  disabled?: boolean;
  projectId?: string;
  projectType?: string | null;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  return <div className="icon-picker-field">
    <ClusterButton ref={trigger} unstyled type="button" className="icon-picker-field__trigger" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
      <span className="icon-picker-field__mark"><ResourceIdentityMark iconId={value} projectId={projectId} projectType={projectType} label={label} /></span>
      <span>Change icon</span>
    </ClusterButton>
    {value ? <ClusterButton variant="quiet" size="compact" disabled={disabled} onClick={() => onChange(null)}>Reset</ClusterButton> : null}
    <ClusterFloatingSurface open={open} anchorRef={trigger} label={`${label} icon`} role="dialog" placement="bottom-start" mobileMode="sheet" autoFocus="first" onDismiss={() => setOpen(false)} className="icon-picker-popover">
      <IconPickerPanel value={value} disabled={disabled} autoFocus onChange={(id) => { onChange(id); setOpen(false); }}
        onUpload={onUpload ? async (file) => { await onUpload(file); setOpen(false); } : undefined} />
    </ClusterFloatingSurface>
  </div>;
}
