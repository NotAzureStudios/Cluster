import { useEffect, useRef, useState } from "react";
import { api, formatApiError } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { requestSecurityPin, openPinSettings } from "../../core/security-pin";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { API_URL } from "../../core/api";
import { InvBlock, InvEmpty, InvFacts, InvList, InvPanel, InvRow, InvView, assetIcon, due, shortDate } from "../inventory/inventory-ui";


// Values are intentionally absent from list payloads. A PIN-verified reveal is
// isolated to this view, never put in account preferences, drafts or app caches.
type AssignedKey = {
  id: string;
  status: "assigned" | "redeemed" | "revoked";
  revision: number;
  assignedAt: string | null;
  expiresAt?: string | null;
  closedAt: string | null;
  pool: { title: string; kind: string; provider: string | null; status: string };
};
type KeyPage = { keys: AssignedKey[]; nextCursor: string | null };
type AssignedAsset = {
  id: string; quantity: number; status: string; effectiveStatus?: string; expiresAt?: string | null; assignedAt: string; revokedAt: string | null; idleNoticeAt?: string | null;
  asset: { id: string; title: string; kind: string; provider: string | null; status: string; photoExt?: string | null; url?: string | null; reference?: string | null; location?: string | null; notes?: string | null; warrantyUntil?: string | null; renewsOn?: string | null; revision?: number };
};
type AssetPage = { allocations: AssignedAsset[]; nextCursor: string | null };

/** `embedded` drops the settings card when shown inside Inventory. */
export function MyInventoryLicensesPanel({ pinConfigured, embedded = false }: { pinConfigured: boolean; embedded?: boolean }) {
  const [keys, setKeys] = useState<AssignedKey[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<AssignedAsset[]>([]);
  const [assetCursor, setAssetCursor] = useState<string | null>(null);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [openAsset, setOpenAsset] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [revealed, setRevealed] = useState<{ id: string; value: string } | null>(null);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const requestId = useRef(0);
  const assetRequestId = useRef(0);
  const mounted = useRef(true);

  function hide() {
    if (revealTimer.current) clearTimeout(revealTimer.current);
    revealTimer.current = null;
    setRevealed(null);
  }

  async function load(cursor: string | null = null) {
    if (inFlight.current) return;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    hide();
    try {
      const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const page = await api<KeyPage>(`/api/me/inventory/keys${suffix}`);
      if (id !== requestId.current || !mounted.current) return;
      setKeys((current) => cursor ? [...current.filter((row) => !page.keys.some((other) => other.id === row.id)), ...page.keys] : page.keys);
      setNextCursor(page.nextCursor);
    } catch (failure) {
      if (id === requestId.current && mounted.current) setError(formatApiError(failure));
    } finally {
      if (id === requestId.current && mounted.current) setLoading(false);
    }
  }

  async function confirmInUse(id: string) {
    setBusyId(id);
    try {
      await api(`/api/me/inventory/allocations/${encodeURIComponent(id)}/in-use`, { method: "POST", body: "{}" });
      if (mounted.current) setAllocations((current) => current.map((row) => row.id === id ? { ...row, idleNoticeAt: null } : row));
    } catch (failure) {
      if (mounted.current) setError(formatApiError(failure));
    } finally {
      if (mounted.current) setBusyId(null);
    }
  }

  async function loadAssets(cursor: string | null = null) {
    const id = ++assetRequestId.current;
    setAssetsLoading(true);
    try {
      const page = await api<AssetPage>(`/api/me/inventory/allocations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (!mounted.current || id !== assetRequestId.current) return;
      setAllocations((current) => cursor ? [...current.filter((row) => !page.allocations.some((other) => other.id === row.id)), ...page.allocations] : page.allocations);
      setAssetCursor(page.nextCursor);
    } catch (failure) {
      if (mounted.current && id === assetRequestId.current) setError(formatApiError(failure));
    } finally {
      if (mounted.current && id === assetRequestId.current) setAssetsLoading(false);
    }
  }

  useEffect(() => {
    const conceal = () => { if (document.visibilityState === "hidden") hide(); };
    document.addEventListener("visibilitychange", conceal);
    return () => document.removeEventListener("visibilitychange", conceal);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load(); void loadAssets();
    return () => { mounted.current = false; requestId.current++; assetRequestId.current++; if (revealTimer.current) clearTimeout(revealTimer.current); };
  }, []);

  async function reveal(key: AssignedKey) {
    if (inFlight.current || loading || assetsLoading || key.status !== "assigned" || key.pool.status !== "active" || Boolean(key.expiresAt && new Date(key.expiresAt) <= new Date())) return;
    if (!pinConfigured) {
      setError("Create a security PIN before revealing assigned keys.");
      openPinSettings();
      return;
    }
    // Ask for the PIN through the shared secure pad, not a persistent text field.
    const pin = await requestSecurityPin({ title: "Reveal assigned license", description: `Verify your PIN to view the key for ${key.pool.title}. The key will automatically hide after 20 seconds.`, purpose: "reveal_assigned_inventory_key", confirmLabel: "Reveal key" });
    if (!pin || !mounted.current || inFlight.current) return;
    inFlight.current = true;
    setBusyId(key.id); setError(""); setNotice(""); hide();
    try {
      const result = await api<{ value: string }>(`/api/me/inventory/keys/${encodeURIComponent(key.id)}/reveal`, {
        method: "POST",
        body: JSON.stringify({ expectedRevision: key.revision, pin }),
      });
      if (!mounted.current || document.visibilityState === "hidden") return;
      setRevealed({ id: key.id, value: result.value });
      revealTimer.current = setTimeout(() => { if (mounted.current) setRevealed(null); revealTimer.current = null; }, 20_000);
      setNotice("Key revealed. Hide it after copying; your clipboard is managed by your operating system.");
    } catch (failure) {
      if (mounted.current) setError(`${formatApiError(failure)} Reload assignments if the key was reassigned or revoked.`);
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusyId(null);
    }
  }

  const selectedAsset = openAsset?.startsWith("a:") ? allocations.find((entry) => entry.id === openAsset.slice(2)) : undefined;
  const selectedKey = openAsset?.startsWith("k:") ? keys.find((entry) => entry.id === openAsset.slice(2)) : undefined;
  const photo = (item: AssignedAsset) => item.asset.photoExt ? `${API_URL}/api/inventory/assets/${encodeURIComponent(item.asset.id)}/photo?v=${item.asset.revision || 0}` : null;
  const keyState = (key: AssignedKey) => {
    const expired = Boolean(key.expiresAt && new Date(key.expiresAt) <= new Date());
    return { expired, available: key.status === "assigned" && key.pool.status === "active" && !expired };
  };
  const close = () => { hide(); setOpenAsset(null); setExpanded(false); };
  const list = <>
    {error && <p role="alert" className="inv-note inv-note--error">{error}<button type="button" disabled={loading || Boolean(busyId)} onClick={() => { void load(); void loadAssets(); }}>Retry</button></p>}
    {!loading && !assetsLoading && !keys.length && !allocations.length && !error && <InvEmpty icon="inventory" title="Nothing assigned to you" />}
    {allocations.length > 0 && <h3 className="inv-group">Equipment & licenses <small>{allocations.length}</small></h3>}
    {allocations.length > 0 && <InvList label="Your equipment and licenses">{allocations.map((item) => {
      const lease = item.expiresAt ? due(item.expiresAt, "Ends", "Ended", 7) : null;
      return <InvRow key={item.id} icon={assetIcon(item.asset.kind)} photo={photo(item)} title={item.asset.title} subtitle={[item.asset.provider, item.quantity > 1 ? `× ${item.quantity}` : ""].filter(Boolean).join(" · ")} selected={openAsset === `a:${item.id}`}
        status={item.idleNoticeAt && item.status === "active" ? { label: "Still using?", tone: "warning" } : (item.effectiveStatus || item.status) !== "active" ? { label: item.effectiveStatus || item.status } : lease?.tone ? lease : { label: "In use", tone: "good" }}
        onClick={() => setOpenAsset(openAsset === `a:${item.id}` ? null : `a:${item.id}`)} />;
    })}</InvList>}
    {assetCursor && <ClusterButton size="compact" variant="quiet" disabled={assetsLoading} onClick={() => void loadAssets(assetCursor)}>Load more assets</ClusterButton>}
    {keys.length > 0 && <h3 className="inv-group">Keys <small>{keys.length}</small></h3>}
    {keys.length > 0 && <InvList label="Your keys">{keys.map((key) => {
      const { expired } = keyState(key);
      return <InvRow key={key.id} icon="game" title={key.pool.title} subtitle={[key.pool.provider || "Studio-issued", key.pool.kind === "game_key" ? "Game key" : "Software license"].join(" · ")} selected={openAsset === `k:${key.id}`}
        status={expired && key.status === "assigned" ? { label: "Expired", tone: "danger" } : key.status === "assigned" ? due(key.expiresAt, "Ends", "Ended", 7) || { label: "Assigned", tone: "good" } : { label: key.status }}
        onClick={() => { hide(); setOpenAsset(openAsset === `k:${key.id}` ? null : `k:${key.id}`); }} />;
    })}</InvList>}
    {nextCursor && <ClusterButton size="compact" variant="quiet" disabled={loading || Boolean(busyId)} onClick={() => void load(nextCursor)}>Load more licenses</ClusterButton>}
    {(loading || assetsLoading) && !keys.length && !allocations.length ? <InvList label="Loading" loading>{[]}</InvList> : null}
  </>;
  const panel = selectedAsset ? <InvPanel icon={assetIcon(selectedAsset.asset.kind)} photo={photo(selectedAsset)} title={selectedAsset.asset.title} subtitle={selectedAsset.asset.provider || undefined}
      status={selectedAsset.asset.status === "active" ? null : { label: "Retired" }} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} notice={{ error, message: notice }}>
      {selectedAsset.idleNoticeAt && selectedAsset.status === "active" ? <p className="inv-note"><ClusterIcon name="clock" />Still using this?<ClusterButton size="compact" variant="primary" disabled={busyId === selectedAsset.id} onClick={() => void confirmInUse(selectedAsset.id)}>Keep it</ClusterButton></p> : null}
      <InvBlock title="Details"><InvFacts rows={[
        ["Serial", selectedAsset.asset.reference], ["Location", selectedAsset.asset.location], ["Quantity", selectedAsset.quantity > 1 ? String(selectedAsset.quantity) : null],
        ["Assigned", shortDate(selectedAsset.assignedAt)], ["Lease ends", selectedAsset.expiresAt ? new Date(selectedAsset.expiresAt).toLocaleString() : null],
        ["Renews", shortDate(selectedAsset.asset.renewsOn)], ["Warranty", shortDate(selectedAsset.asset.warrantyUntil)],
        ["Link", selectedAsset.asset.url ? <a href={selectedAsset.asset.url} target="_blank" rel="noreferrer">{selectedAsset.asset.url.replace(/^https?:\/\//, "").slice(0, 48)}</a> : null],
      ]} />{selectedAsset.asset.notes ? <p className="inv-notes">{selectedAsset.asset.notes}</p> : null}</InvBlock>
    </InvPanel>
    : selectedKey ? <InvPanel icon="game" title={selectedKey.pool.title} subtitle={selectedKey.pool.provider || "Studio-issued"} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} notice={{ error, message: notice }}
      actions={revealed?.id === selectedKey.id ? null : <ClusterButton size="compact" variant="primary" disabled={!keyState(selectedKey).available || Boolean(busyId) || loading} busy={busyId === selectedKey.id} onClick={() => void reveal(selectedKey)}><ClusterIcon name="lock" />{keyState(selectedKey).available ? "Reveal with PIN" : "Unavailable"}</ClusterButton>}>
      {revealed?.id === selectedKey.id ? <div className="inv-secret" role="group" aria-label="Temporarily revealed key">
        <code>{revealed.value}</code>
        <ClusterButton size="compact" variant="quiet" onClick={() => void copyClusterText(revealed.value).then((copied) => mounted.current && setNotice(copied ? "Copied." : "Clipboard copy was blocked."))}>Copy key</ClusterButton>
        <ClusterButton size="compact" variant="quiet" onClick={hide}>Hide now</ClusterButton>
        <i className="inv-secret__timer" aria-hidden="true" />
      </div> : null}
      <InvBlock title="Details"><InvFacts rows={[
        ["Type", selectedKey.pool.kind === "game_key" ? "Game key" : "Software license"], ["Assigned", shortDate(selectedKey.assignedAt)],
        ["Access ends", selectedKey.expiresAt ? new Date(selectedKey.expiresAt).toLocaleString() : null], ["Pool", selectedKey.pool.status === "active" ? null : "Closed"],
      ]} /></InvBlock>
    </InvPanel> : null;
  return <section className={embedded ? "inv-mine" : "settings-section-v092 inv-mine"} aria-label="My licenses">
    <InvView open={Boolean(panel)} expanded={expanded} list={list} panel={panel} />
  </section>;
}
