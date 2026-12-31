import { useState, type ReactNode } from "react";
import type { ClusterFaqEntry } from "@cluster/shared";
import { ClusterIcon } from "../../components/ClusterIcon";
import { useLibraryDerivative } from "../library/library-derivative-client";
import { ItemPicker } from "../picker";

/** Pieces the portal's settings and a project's public page are both made of. */
export const Row = ({ label, note, wide = false, children }: { label: string; note?: string; wide?: boolean; children: ReactNode }) => <div className="pe-row" data-wide={wide || undefined}><span>{label}{note ? <small>{note}</small> : null}</span><div>{children}</div></div>;
export const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => <section className="pe-section"><header><h3>{title}</h3>{action}</header>{children}</section>;

function Picture({ id }: { id: string }) { const { image } = useLibraryDerivative(id, "thumbnail"); return image ? <img src={image} alt="" /> : <ClusterIcon name="image" />; }
export function PictureField({ value, title, onChange, shape = "wide" }: { value: string | null; title: string; onChange: (id: string | null) => void; shape?: "wide" | "square" }) {
  const [picking, setPicking] = useState(false);
  return <div className="pe-picture" data-shape={shape}><button type="button" aria-label={value ? `Change: ${title}` : title} title={title} onClick={() => setPicking(true)}>{value ? <Picture id={value} /> : <ClusterIcon name="plus" />}</button>{value ? <button type="button" className="pe-x" aria-label="Remove the picture" onClick={() => onChange(null)}><ClusterIcon name="close" /></button> : null}
    {picking ? <ItemPicker filesOnly accept="image/*" title={title} action="Use" onClose={() => setPicking(false)} onChoose={(items) => { setPicking(false); if (items[0]) onChange(items[0].id); }} /> : null}</div>;
}
export function PicturesField({ value, max, onChange }: { value: string[]; max: number; onChange: (ids: string[]) => void }) {
  const [picking, setPicking] = useState(false);
  return <div className="pe-pictures">{value.map((id, index) => <div key={id} className="pe-picture" data-shape="wide"><button type="button" title="Move left" aria-label="Move left" disabled={!index} onClick={() => onChange(value.map((entry, at) => at === index - 1 ? id : at === index ? value[index - 1]! : entry))}><Picture id={id} /></button><button type="button" className="pe-x" aria-label="Remove" onClick={() => onChange(value.filter((entry) => entry !== id))}><ClusterIcon name="close" /></button></div>)}
    {value.length < max ? <div className="pe-picture" data-shape="wide"><button type="button" aria-label="Add pictures" onClick={() => setPicking(true)}><ClusterIcon name="plus" /></button></div> : null}
    {picking ? <ItemPicker multiple max={max - value.length} filesOnly accept="image/*" title="Pictures" action="Add" onClose={() => setPicking(false)} onChoose={(items) => { setPicking(false); onChange([...new Set([...value, ...items.map((item) => item.id)])].slice(0, max)); }} /> : null}</div>;
}

export function FaqEditor({ value, onChange }: { value: ClusterFaqEntry[]; onChange: (value: ClusterFaqEntry[]) => void }) {
  const set = (index: number, patch: Partial<ClusterFaqEntry>) => onChange(value.map((entry, at) => at === index ? { ...entry, ...patch } : entry));
  const move = (index: number, by: number) => { const next = [...value], [entry] = next.splice(index, 1); next.splice(index + by, 0, entry!); onChange(next); };
  return <div className="pe-faq">{value.map((entry, index) => <div key={index}><input value={entry.question} maxLength={200} placeholder="Question" aria-label="Question" onChange={(event) => set(index, { question: event.target.value })} /><textarea rows={2} value={entry.answer} maxLength={4000} placeholder="Answer" aria-label="Answer" onChange={(event) => set(index, { answer: event.target.value })} />
    <span><button type="button" aria-label="Move up" disabled={!index} onClick={() => move(index, -1)}><ClusterIcon name="chevron-up" /></button><button type="button" aria-label="Move down" disabled={index === value.length - 1} onClick={() => move(index, 1)}><ClusterIcon name="chevron-down" /></button><button type="button" aria-label="Remove" onClick={() => onChange(value.filter((_, at) => at !== index))}><ClusterIcon name="trash" /></button></span></div>)}
    {value.length < 40 ? <button type="button" className="pe-add" onClick={() => onChange([...value, { question: "", answer: "" }])}><ClusterIcon name="plus" />Add a question</button> : null}</div>;
}
/** Short words typed one after another: versions, platforms, blocked words. */
export function WordsField({ value, placeholder, onChange }: { value: string[]; placeholder: string; onChange: (value: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => { const words = text.split(/[,\n]/).map((word) => word.trim()).filter(Boolean); if (words.length) onChange([...new Set([...value, ...words])]); setText(""); };
  return <div className="pe-words">{value.map((word) => <span key={word}>{word}<button type="button" aria-label={`Remove ${word}`} onClick={() => onChange(value.filter((entry) => entry !== word))}><ClusterIcon name="close" /></button></span>)}<input value={text} placeholder={placeholder} aria-label={placeholder} onChange={(event) => setText(event.target.value)} onBlur={add} onKeyDown={(event) => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); add(); } else if (event.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1)); }} /></div>;
}
