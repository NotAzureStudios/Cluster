import { useEffect, useRef, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { InvBlock } from "./inventory-ui";

type CustodyCase = { keyId: string; userId: string | null; revision: number;
  expiresAt: string | null; firstRevealedAt: string | null; reason: string; requiresReview: boolean };
type CustodyReview = { asOf: string; poolTitle: string; cases: CustodyCase[];
  nextCursor: string | null; scope: string; hasGlobalCounts: false; revealsAuthorized: false; containsVaultSecrets: false };
const explanation: Record<string, string> = {
  no_known_custody_blocker: "No known blocker",
  pool_closed: "Pool is closed",
  key_expired: "Assignment expired",
  key_expires_soon: "Expires within 7 days",
  vault_revoked: "Vault record revoked",
  vault_expired: "Vault record expired",
  vault_expires_soon: "Vault record expires within 7 days",
  recipient_missing: "Holder not found",
  recipient_inactive: "Holder no longer has access",
  recipient_access_expires_soon: "Holder's access ends within 7 days",
};

/** On-demand, administrative, secret-free review of assigned key custody. */
export function InventoryKeyCustodyReview({ poolId }: { poolId: string }) {
  const [review, setReview] = useState<CustodyReview | null>(null);
  const [rows, setRows] = useState<CustodyCase[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  useEffect(() => {
    sequence.current++;
    setReview(null); setRows([]); setLoading(false); setError("");
    return () => { sequence.current++; };
  }, [poolId]);
  const load = async (cursor?: string) => {
    if (loading || !poolId) return;
    const current = ++sequence.current;
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);
      const result = await api<{ review: CustodyReview }>(`/api/admin/inventory/key-pools/${encodeURIComponent(poolId)}/custody-review?${params}`);
      if (sequence.current !== current) return;
      setReview(result.review);
      setRows((old) => cursor ? [...old, ...result.review.cases.filter((item) => !old.some((prev) => prev.keyId === item.keyId))] : result.review.cases);
    } catch (failure) {
      if (sequence.current === current) setError(failure instanceof Error ? failure.message : "Custody review unavailable");
    } finally {
      if (sequence.current === current) setLoading(false);
    }
  };
  const flagged = rows.filter((item) => item.requiresReview);
  return <InvBlock title="Custody check" aside={<ClusterButton size="compact" variant="quiet" disabled={loading} onClick={() => void load()}><ClusterIcon name="refresh" />{loading ? "Checking…" : review ? "Check again" : "Inspect assigned keys"}</ClusterButton>}>
    {error && <p className="inv-note inv-note--error" role="alert">{error}</p>}
    {!review && !error ? <p className="inv-muted">Checks each assigned key's lease, its Vault record and the holder's access. No key values are loaded.</p> : null}
    {review && <>
      <p role="status" className="inv-muted">{flagged.length ? `${flagged.length} of ${rows.length} need review` : rows.length ? `All ${rows.length} assigned keys look fine` : "No assigned keys"} · {new Date(review.asOf).toLocaleTimeString()}</p>
      <ul className="inv-keys">{flagged.map((item) => <li key={item.keyId}><div className="inv-key">
        <code>{item.keyId.slice(0, 8)}</code>
        <span className="inv-key__holder">{explanation[item.reason] || "Unknown state, review required"}</span>
        {item.expiresAt ? <span className="inv-pill" data-tone="warning">{new Date(item.expiresAt).toLocaleDateString()}</span> : null}
      </div></li>)}</ul>
      {review.nextCursor && <ClusterButton size="compact" variant="quiet" disabled={loading} onClick={() => void load(review.nextCursor || undefined)}>Check the next 50</ClusterButton>}
    </>}
  </InvBlock>;
}
