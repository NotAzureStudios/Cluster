import { useRef, type ReactNode } from "react";
import type { ClusterFaqEntry } from "@cluster/shared";
import { renderMarkdown } from "../../../core/markdown";
import { formatRelativeTime } from "../../../core/format";
import { ClusterIcon, type ClusterIconName } from "../../../components/ClusterIcon";
import { picture, type News, type PublicTicket } from "./player-api";

export type Go = (path: string) => void;
export const KIND: Record<string, { icon: ClusterIconName; label: string; plural: string; ask: string }> = {
  bug: { icon: "warning", label: "Bug", plural: "Bugs", ask: "Report a bug" }, idea: { icon: "spark", label: "Idea", plural: "Ideas", ask: "Share an idea" }, support: { icon: "comment", label: "Support", plural: "Support", ask: "Get help" },
  contact: { icon: "mail", label: "Contact", plural: "Contact", ask: "Contact us" }, application: { icon: "users", label: "Application", plural: "Applications", ask: "Apply" }, request: { icon: "ticket", label: "Request", plural: "Requests", ask: "Ask" },
};
export const Status = ({ ticket }: { ticket: Pick<PublicTicket, "tone" | "statusLabel" | "stage"> }) => <span className="pw-status" data-tone={ticket.tone}>{ticket.stage || ticket.statusLabel}</span>;

/** A project's picture, or its colour when it has none. */
export function Cover({ path, color, width, className = "", children }: { path: string | null; color: string | null; width: number; className?: string; children?: ReactNode }) {
  return <div className={`pw-cover ${className}`} style={{ ["--cover" as string]: color || "var(--portal-accent)" }} data-empty={!path || undefined}>{path ? <img src={picture(path, width)} alt="" loading="lazy" /> : null}{children}</div>;
}

export function TicketRow({ ticket, project, unread, go }: { ticket: PublicTicket; project?: boolean; unread?: boolean; go: Go }) {
  return <li><button type="button" className="pw-row" onClick={() => go(`/t/${ticket.number}`)}>
    <span className="pw-row__kind" data-kind={ticket.kind}><ClusterIcon name={KIND[ticket.kind]?.icon || "ticket"} /></span>
    <span className="pw-row__main"><strong>{ticket.title}</strong><small><b>{ticket.code}</b>{project && ticket.project ? <span>{ticket.project.name}</span> : null}<time>{formatRelativeTime(ticket.updatedAt)}</time></small></span>
    {unread ? <i className="pw-dot" aria-label="New reply" /> : null}
    {ticket.votes ? <span className="pw-votes"><ClusterIcon name="chevron-up" />{ticket.votes}</span> : null}
    <Status ticket={ticket} />
  </button></li>;
}

export function Faq({ entries }: { entries: ClusterFaqEntry[] }) {
  return entries.length ? <section className="pw-block"><h2>Questions</h2><div className="pw-faq">{entries.map((entry) => <details key={entry.question}><summary>{entry.question}<ClusterIcon name="chevron-down" /></summary><div className="pw-md">{renderMarkdown(entry.answer)}</div></details>)}</div></section> : null;
}
export function NewsList({ items }: { items: News[] }) {
  return items.length ? <section className="pw-block"><h2>News</h2><div className="pw-news">{items.map((item) => <article key={item.id}><header><strong>{item.title}</strong><time>{formatRelativeTime(item.publishedAt)}</time></header><div className="pw-md">{renderMarkdown(item.body)}</div></article>)}</div></section> : null;
}
export const BackButton = ({ go, to = "/" }: { go: Go; to?: string }) => <button type="button" className="pw-back" aria-label="Back" title="Back" onClick={() => go(to)}><ClusterIcon name="chevron-left" /></button>;

/** Copies and says so on the button itself. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const button = useRef<HTMLButtonElement | null>(null);
  return <button ref={button} type="button" className="pw-copy" title={label} aria-label={label} onClick={() => { void navigator.clipboard?.writeText(text); button.current?.setAttribute("data-done", ""); setTimeout(() => button.current?.removeAttribute("data-done"), 1600); }}><ClusterIcon name="copy" /><ClusterIcon name="check" /></button>;
}

export const FILE_TYPES = "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/quicktime,video/webm";
/** Picks files and says which ones won't go. */
export function FilePicker({ files, onChange, onError, pdf = false }: { files: File[]; onChange: (files: File[]) => void; onError: (message: string) => void; pdf?: boolean }) {
  const input = useRef<HTMLInputElement | null>(null), accept = pdf ? `${FILE_TYPES},application/pdf` : FILE_TYPES, limit = (file: File) => (file.type.startsWith("video/") ? 50 : file.type === "application/pdf" ? 25 : 20) * 1024 * 1024;
  function add(list: FileList | null) {
    const picked = [...(list || [])], refused = picked.filter((file) => !accept.split(",").includes(file.type) || file.size > limit(file));
    onError(refused.length ? `${refused.map((file) => file.name).join(", ")}: pictures up to 20 MB, videos up to 50 MB${pdf ? ", PDFs up to 25 MB" : ""}.` : "");
    onChange([...files, ...picked.filter((file) => !refused.includes(file))].slice(0, 6));
    if (input.current) input.current.value = "";
  }
  return <div className="pw-files">
    {files.map((file, index) => <span key={`${file.name}-${index}`}><ClusterIcon name={file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : "pdf"} /><b>{file.name}</b><button type="button" aria-label={`Remove ${file.name}`} onClick={() => onChange(files.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button></span>)}
    {files.length < 6 ? <button type="button" className="pw-files__add" onClick={() => input.current?.click()}><ClusterIcon name="image" />{pdf ? "Add files" : "Add pictures or video"}</button> : null}
    <input ref={input} type="file" hidden multiple accept={accept} onChange={(event) => add(event.target.files)} />
  </div>;
}
