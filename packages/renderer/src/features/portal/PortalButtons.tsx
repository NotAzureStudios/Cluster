import { useRef, useState } from "react";
import { CLUSTER_PORTAL_BUTTON_LIMIT, CLUSTER_PORTAL_BUTTON_PAGES, type ClusterPlayerPortalSettings, type ClusterPortalButton } from "@cluster/shared";
import { CompactColorField } from "../../components/ColorField";
import { ClusterFloatingSurface } from "../../components/ClusterFloatingSurface";
import { ClusterIcon } from "../../components/ClusterIcon";
import { IconPickerPanel } from "../../components/ResourceIconPicker";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { iconLabel } from "../../core/icon-library";
import type { PortalForm } from "./PlayerPortalSetup";

const LOOKS = [["filled", "Filled"], ["plain", "Plain"], ["icon", "Icon only"]] as const;
const host = (address: string) => { try { return new URL(/^https?:/i.test(address) ? address : `https://${address}`).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** The buttons at the top of the player portal, in order. */
export function PortalButtons({ value, forms, projects, onChange }: { value: ClusterPlayerPortalSettings; forms: PortalForm[]; projects: Array<{ id: string; name: string; externalName?: string | null }>; onChange: (buttons: ClusterPortalButton[]) => void }) {
  const buttons = value.buttons, set = (index: number, patch: Partial<ClusterPortalButton>) => onChange(buttons.map((button, at) => at === index ? { ...button, ...patch } : button));
  const move = (index: number, by: number) => { const next = [...buttons], [button] = next.splice(index, 1); next.splice(index + by, 0, button!); onChange(next); };
  const off: Partial<Record<string, boolean>> = { join: !value.join.enabled, contact: !value.contact.enabled, bug: !value.types.bug, idea: !value.types.idea, support: !value.types.support };
  const named = (button: ClusterPortalButton) => button.to === "link" ? host(button.target) || "Text" : button.to === "form" ? forms.find((form) => form.id === button.target)?.title || "Text" : button.to === "project" ? projects.filter((project) => project.id === button.target).map((project) => project.externalName || project.name)[0] || "Text" : CLUSTER_PORTAL_BUTTON_PAGES[button.to];
  return <div className="pe-buttons">
    {buttons.map((button, index) => <div key={index} className="pe-button" data-off={off[button.to] || undefined}>
      <IconField value={button.icon} onChange={(icon) => set(index, { icon, ...(icon && !button.label && button.to === "link" ? { label: iconLabel(icon) } : {}), ...(icon || button.look !== "icon" ? {} : { look: "plain" }) })} />
      <input value={button.label} maxLength={30} placeholder={named(button)} aria-label="Text on the button" onChange={(event) => set(index, { label: event.target.value })} />
      <select value={button.to === "form" || button.to === "project" ? `${button.to}:${button.target}` : button.to} aria-label="Goes to" onChange={(event) => { const [to, ...rest] = event.target.value.split(":"); set(index, { to: to as ClusterPortalButton["to"], target: rest.join(":") }); }}>
        <option value="link">A link</option>
        <optgroup label="Pages">{Object.entries(CLUSTER_PORTAL_BUTTON_PAGES).map(([page, label]) => <option key={page} value={page}>{label}{off[page] ? " (off)" : ""}</option>)}</optgroup>
        {forms.length ? <optgroup label="Forms">{forms.map((form) => <option key={form.id} value={`form:${form.id}`}>{form.title}</option>)}</optgroup> : null}
        {projects.length ? <optgroup label="Projects">{projects.map((project) => <option key={project.id} value={`project:${project.id}`}>{project.externalName || project.name}</option>)}</optgroup> : null}
      </select>
      <select value={button.look} aria-label="Look" onChange={(event) => set(index, { look: event.target.value as ClusterPortalButton["look"] })}>{LOOKS.map(([look, label]) => <option key={look} value={look} disabled={look === "icon" && !button.icon}>{label}</option>)}</select>
      <span className="pe-button__end">{button.look === "filled" ? <CompactColorField value={button.color || "#57c1ff"} label="Button" showLabel={false} showValue={false} onChange={(color) => set(index, { color })} /> : null}
        <button type="button" aria-label="Move up" title="Move up" disabled={!index} onClick={() => move(index, -1)}><ClusterIcon name="chevron-up" /></button><button type="button" aria-label="Move down" title="Move down" disabled={index === buttons.length - 1} onClick={() => move(index, 1)}><ClusterIcon name="chevron-down" /></button>
        <button type="button" aria-label="Remove" title="Remove" onClick={() => onChange(buttons.filter((_, at) => at !== index))}><ClusterIcon name="trash" /></button></span>
      {button.to === "link" ? <input className="pe-button__url" type="url" inputMode="url" value={button.target} maxLength={500} placeholder="https://" aria-label="Web address" onChange={(event) => set(index, { target: event.target.value })} /> : null}
    </div>)}
    {buttons.length < CLUSTER_PORTAL_BUTTON_LIMIT ? <button type="button" className="pe-add" onClick={() => onChange([...buttons, { label: "", icon: null, look: "plain", color: null, to: "link", target: "" }])}><ClusterIcon name="plus" />Add a button</button> : null}
  </div>;
}

function IconField({ value, onChange }: { value: string | null; onChange: (icon: string | null) => void }) {
  const [open, setOpen] = useState(false), trigger = useRef<HTMLButtonElement | null>(null);
  return <span className="pe-button__icon"><button ref={trigger} type="button" aria-label={value ? "Change the icon" : "Add an icon"} title={value ? "Change the icon" : "Add an icon"} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{value ? <ResourceIdentityMark iconId={value} label="Icon" /> : <ClusterIcon name="plus" />}</button>
    <ClusterFloatingSurface open={open} anchorRef={trigger} label="Button icon" role="dialog" placement="bottom-start" mobileMode="sheet" autoFocus="first" onDismiss={() => setOpen(false)} className="icon-picker-popover"><IconPickerPanel value={value} autoFocus onChange={(icon) => { onChange(icon); setOpen(false); }} />{value ? <button type="button" className="pe-add" onClick={() => { onChange(null); setOpen(false); }}><ClusterIcon name="trash" />Remove the icon</button> : null}</ClusterFloatingSurface></span>;
}
