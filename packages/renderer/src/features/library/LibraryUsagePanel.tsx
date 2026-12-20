import { useEffect, useState } from "react";
import type { ClusterResourceAddress } from "@cluster/shared";
import { queryApi } from "../../core/api";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { clusterResourceNavigation } from "../workflow/resource-navigation";
import { openClusterWorkNavigation } from "../workflow/work-navigation";

type Use = { kind: string; id: string; title: string; detail: string };
const ICONS: Record<string, ClusterIconName> = { whiteboard: "whiteboard", card: "ticket", board: "board", library: "note", packet: "packet", collection: "folder", project: "project" };

/** Everything that points at this item, for "Used in". */
export function LibraryUsagePanel({ itemId, onOpenCollection }: { itemId: string; onOpenCollection?: (id: string) => void }) {
  const [uses, setUses] = useState<Use[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setUses(null);
    void queryApi<{ uses: Use[] }>(`/api/library/${encodeURIComponent(itemId)}/usage`, { staleMs: 15_000, maxAgeMs: 5 * 60_000, tags: ["library", `library:${itemId}`] })
      .then((result) => { if (!cancelled) setUses(result.uses || []); }).catch(() => { if (!cancelled) setUses([]); });
    return () => { cancelled = true; };
  }, [itemId]);
  if (!uses) return <p className="lib-insp__muted">Looking…</p>;
  if (!uses.length) return <p className="lib-insp__muted">Not used anywhere yet.</p>;
  return <ul className="lib-usage">{uses.map((use) => {
    const target = use.kind === "collection" ? null : clusterResourceNavigation({ kind: use.kind, id: use.id } as ClusterResourceAddress);
    const open = use.kind === "collection" ? (onOpenCollection ? () => onOpenCollection(use.id) : undefined) : target ? () => openClusterWorkNavigation(target) : undefined;
    return <li key={`${use.kind}:${use.id}:${use.detail}`}>
      <button type="button" disabled={!open} onClick={open}>
        <ClusterIcon name={ICONS[use.kind] || "link"} /><span><b>{use.title}</b><small>{use.detail}</small></span>
      </button>
    </li>;
  })}</ul>;
}
