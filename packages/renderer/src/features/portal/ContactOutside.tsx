import { useCallback, useEffect, useState } from "react";
import { api } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { formatRelativeTime } from "../../core/format";
import { showToast } from "../../core/toasts";
import { ClusterIcon } from "../../components/ClusterIcon";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { openTicket } from "../tickets/ticket-navigation";
import { KIND_ICON } from "../tickets/ticket-types";

type Outside = { canLink: boolean; links: Array<{ id: string; createdAt: string; expiresAt: string | null; used: boolean; by: string | null }>; tickets: Array<{ id: string; code: string; kind: string; title: string; statusLabel: string; lastActivityAt: string }> };
/** What a contact wrote to the studio, and a private link that opens a chat with them. */
export function ContactOutside({ contactId }: { contactId: string }) {
  const [value, setValue] = useState<Outside | null>(null), [error, setError] = useState("");
  const load = useCallback(() => api<Outside>(`/api/contacts/${contactId}/outside`).then(setValue).catch(() => setValue(null)), [contactId]);
  useEffect(() => { void load(); }, [load]);
  if (!value || (!value.canLink && !value.tickets.length)) return null;
  async function make() { try { const made = await api<{ url: string }>(`/api/contacts/${contactId}/links`, { method: "POST", body: "{}" }); await copyClusterText(made.url); showToast({ tone: "success", icon: "link", title: "Private link copied", message: "It opens a chat with them for 30 days. Send it only to them." }); setError(""); await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't work."); } }
  async function stop(id: string) { if (await confirmCluster({ title: "Turn this link off?", message: "They can't open the chat with it anymore. What was said stays here.", confirmLabel: "Turn off", tone: "danger" })) await api(`/api/contacts/${contactId}/links/${id}`, { method: "DELETE" }).then(load).catch(() => undefined); }
  return <section className="contacts__outside"><header><h3>With the studio</h3>{value.canLink ? <button type="button" onClick={() => void make()}><ClusterIcon name="link" />Private chat link</button> : null}</header>
    {error ? <p role="alert">{error}</p> : null}
    {value.tickets.map((ticket) => <button key={ticket.id} type="button" className="contacts__ticket" onClick={() => openTicket(ticket.id)}><ClusterIcon name={KIND_ICON[ticket.kind] || "ticket"} /><span><b>{ticket.title}</b><small>{ticket.code} · {ticket.statusLabel} · {formatRelativeTime(ticket.lastActivityAt)}</small></span></button>)}
    {value.links.map((link) => <div key={link.id} className="contacts__ticket"><ClusterIcon name="link" /><span><b>{link.used ? "Link in use" : "Link not opened yet"}</b><small>{link.expiresAt ? `Until ${new Date(link.expiresAt).toLocaleDateString()}` : "No end date"}{link.by ? ` · ${link.by}` : ""}</small></span><button type="button" aria-label="Turn off" title="Turn off" onClick={() => void stop(link.id)}><ClusterIcon name="close" /></button></div>)}
  </section>;
}
