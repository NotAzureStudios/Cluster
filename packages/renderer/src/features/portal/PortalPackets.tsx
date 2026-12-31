import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { api, API_URL } from "../../core/api";
import { PacketCover, Ring } from "../packets/PacketCover";
import { PacketReader } from "../packets/PacketReader";
import { dueTone, dueWords, type PacketCard } from "../packets/packet-types";
import "../packets/packets.css";

const portalPacket = (id: string) => `/api/portal/packets/${encodeURIComponent(id)}`;
const image = (packet: PacketCard) => packet.cover.itemId ? `${API_URL}${portalPacket(packet.id)}/cover` : null;

/** Packets the studio shared with this account. */
export function usePortalPackets() {
  const [packets, setPackets] = useState<PacketCard[]>([]);
  const load = useCallback(() => api<{ packets: PacketCard[] }>("/api/portal/packets").then((result) => setPackets(result.packets)).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  return { packets, load };
}

/** On the portal's home: what the studio is waiting for them to read. */
export function PacketsToRead({ packets, onOpen }: { packets: PacketCard[]; onOpen: (id: string) => void }) {
  const mine = packets.filter((packet) => packet.needsMe);
  return mine.length ? <section className="portal__panel"><header><h2>To read</h2></header><ul className="pkt-portal">{mine.map((packet) => <li key={packet.id}><button type="button" onClick={() => onOpen(packet.id)}>
    <PacketCover size="small" title={packet.title} kind={packet.kind} color={packet.cover.color} image={image(packet)} /><span><strong>{packet.title}</strong><small data-tone={packet.dueAt ? dueTone(packet.dueAt) : undefined}>{packet.dueAt ? dueWords(packet.dueAt) : "Required"}</small></span><Ring done={packet.done} total={packet.partCount} /></button></li>)}</ul></section> : null;
}

export function PortalPackets({ packets, openId, onOpen, reload }: { packets: PacketCard[]; openId: string | null; onOpen: (id: string | null) => void; reload: () => void }) {
  if (openId) return <div className="pkt pkt-portal__open"><PacketReader base={portalPacket(openId)} onBack={() => onOpen(null)} onChanged={reload} /></div>;
  return <section className="portal__page pkt"><header className="portal__page-head"><h1>Packets</h1></header>
    <ul className="pkt-shelf">{packets.map((packet) => <li key={packet.id}><button type="button" className="pkt-card" aria-label={packet.title} onClick={() => onOpen(packet.id)}>
      <PacketCover title={packet.title} kind={packet.kind} color={packet.cover.color} image={image(packet)} />
      <i className="pkt-card__bar" data-done={packet.finishedAt ? true : undefined} style={{ "--share": packet.partCount ? packet.done / packet.partCount : 0 } as CSSProperties} />
      <span className="pkt-card__foot"><span>{packet.finishedAt ? "Done" : packet.done ? `${packet.done} of ${packet.partCount}` : `${packet.partCount} part${packet.partCount === 1 ? "" : "s"}`}</span>{packet.dueAt ? <small data-tone={dueTone(packet.dueAt)}>{dueWords(packet.dueAt)}</small> : null}</span>
    </button></li>)}</ul></section>;
}
