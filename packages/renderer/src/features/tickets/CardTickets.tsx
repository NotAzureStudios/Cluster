import { useCallback, useEffect, useState } from "react";
import { parseClusterTicketCode } from "@cluster/shared";
import { api } from "../../core/api";
import { useLiveEvent } from "../../core/live-events";
import { useToolAccess } from "../../core/use-tool-access";
import { ClusterIcon } from "../../components/ClusterIcon";
import { openTicket } from "./ticket-navigation";
import { KIND_ICON } from "./ticket-types";
import "./card-tickets.css";

type Row = { id: string; code: string; kind: string; title: string; statusLabel: string; tone: string; votes: number };
/** The tickets a card settles. Moving the card moves them, and typing #0142 adds one. */
export function CardTickets({ cardId, canEdit }: { cardId: string; canEdit: boolean }) {
  const [rows, setRows] = useState<Row[]>([]), [adding, setAdding] = useState(false), [text, setText] = useState(""), [error, setError] = useState(""), tickets = useToolAccess("tickets");
  const load = useCallback(() => api<{ tickets: Row[] }>(`/api/cards/${cardId}/tickets`).then((value) => setRows(value.tickets)).catch(() => undefined), [cardId]);
  useEffect(() => { void load(); }, [load]);
  useLiveEvent(["tickets"], () => { void load(); });
  async function add() {
    const code = parseClusterTicketCode(text);
    if (!code) { if (text.trim()) setError("Type the number, like #0142."); else setAdding(false); return; }
    try { const { ticket } = await api<{ ticket: { id: string } }>(`/api/studio/tickets/number/${code.number}`); await api(`/api/studio/tickets/${ticket.id}/card`, { method: "POST", body: JSON.stringify({ cardId }) }); setText(""); setAdding(false); setError(""); await load(); }
    catch (reason) { setError(reason instanceof Error && reason.message !== "Not found." ? reason.message : "There's no ticket with that number."); }
  }
  if (!rows.length && !(canEdit && tickets)) return null;
  return <section className="card-tickets"><header><h4>Tickets</h4>{canEdit && tickets && !adding ? <button type="button" aria-label="Add a ticket" title="Add a ticket" onClick={() => setAdding(true)}><ClusterIcon name="plus" /></button> : null}</header>
    {rows.map((row) => <div key={row.id}><button type="button" disabled={!tickets} onClick={() => openTicket(row.id)}><ClusterIcon name={KIND_ICON[row.kind] || "ticket"} /><b>{row.code}</b><span>{row.title}</span><i data-tone={row.tone}>{row.statusLabel}</i></button>{canEdit && tickets ? <button type="button" aria-label={`Take ${row.code} off`} title="Take it off" onClick={() => void api(`/api/studio/tickets/${row.id}/card`, { method: "DELETE" }).then(load).catch(() => undefined)}><ClusterIcon name="close" /></button> : null}</div>)}
    {adding ? <form onSubmit={(event) => { event.preventDefault(); void add(); }}><input autoFocus value={text} placeholder="#0142" aria-label="Ticket number" onChange={(event) => { setText(event.target.value); setError(""); }} onBlur={() => void add()} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setAdding(false); setText(""); } }} /></form> : null}
    {error ? <p role="alert">{error}</p> : null}</section>;
}
