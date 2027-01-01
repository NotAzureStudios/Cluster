import { useEffect, useRef, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterFloatingSurface } from "../../components/ClusterFloatingSurface";
import { ClusterIcon } from "../../components/ClusterIcon";
import { TransferRateChart } from "../../components/TransferRateChart";
import { reportDesktopProgress } from "../../core/desktop";
import { formatTransferRate, transferDuration } from "./transfer-telemetry";
import { openDownloadsPage, openTransfersPage, retryAllTransfers, useTransferCenter } from "../transfers/transfer-activity";
import { DirectionGlyph, TransferAlerts, TransferCommands, useTransferActions } from "../transfers/TransferParts";
import "../transfers/transfers.css";

/** Top-bar summary of transfers. The full manager lives on the Transfers page. */
export function TaskbarTransferCenter() {
  const center = useTransferCenter();
  const actions = useTransferActions();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const failed = center.attention.length;
  const working = center.moving.length > 0;
  useEffect(() => reportDesktopProgress(working, working ? center.percent : null), [working, center.percent]);
  useEffect(() => () => reportDesktopProgress(false, null), []);
  const rows = [...center.moving, ...center.attention, ...center.upNext].slice(0, 5);
  const label = failed
    ? `${failed} transfer${failed === 1 ? "" : "s"} need attention`
    : center.activeCount
      ? `${center.activeCount} transfer${center.activeCount === 1 ? "" : "s"}${center.percent !== null ? `, ${center.percent}%` : ""}${center.eta !== null ? `, ${transferDuration(center.eta)} left` : ""}`
      : "Transfers";
  return (
    <div className="cluster-transfer-center">
      <ClusterButton
        ref={triggerRef}
        unstyled
        type="button"
        className={`cl-tb-action cl-tb-action--icon cluster-transfer-trigger ${open ? "is-active" : ""} ${failed ? "has-error" : ""}`}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => { if (!actions.isExecuting()) setOpen((value) => !value); }}
      >
        <ClusterIcon name={center.downloadingCount && !center.uploadingCount ? "download" : "upload"} className="cl-tb-action__icon" />
        {center.activeCount ? <span className="cluster-transfer-trigger__counts" aria-hidden="true">{center.activeCount}</span> : null}
        {center.percent !== null && center.activeCount ? <span className="cluster-transfer-trigger__progress" aria-hidden="true"><i style={{ width: `${center.percent}%` }} /></span> : null}
      </ClusterButton>
      <ClusterFloatingSurface open={open} anchorRef={triggerRef} placement="bottom-end" mobileMode="sheet" className="tx-mini" label="Transfers" onDismiss={() => setOpen(false)} canDismiss={() => !actions.isExecuting()} aria-busy={Boolean(actions.pending)}>
        <header className="tx-mini__head">
          <strong>Transfers</strong>
          <span className="tx-mini__rate" data-kind="down"><ClusterIcon name="download" />{formatTransferRate(center.downBps)}</span>
          <span className="tx-mini__rate" data-kind="up"><ClusterIcon name="upload" />{formatTransferRate(center.upBps)}</span>
        </header>
        {center.points.length > 1 ? <TransferRateChart samples={center.points} compact slots={60} /> : null}
        <TransferAlerts center={center} actions={actions} />
        {rows.length ? <div className="tx-mini__list">
          {rows.map((row) => <article key={row.key} className="tx-mini__row" data-phase={row.phase}>
            <DirectionGlyph row={row} />
            <div>
              <strong title={row.name}>{row.name}</strong>
              {row.percent !== null && row.phase !== "attention" ? <div className="tx-bar" data-phase={row.phase} data-direction={row.direction}><i style={{ width: `${row.percent}%` }} /></div> : null}
              <span>{row.phase === "moving" && row.eta !== null ? `${row.percent ?? 0}% · ${transferDuration(row.eta)} left` : row.error || row.status}</span>
            </div>
            <TransferCommands row={row} actions={actions} />
          </article>)}
        </div> : <div className="tx-mini__empty"><ClusterIcon name="check" /><span>Nothing transferring</span></div>}
        <footer className="tx-mini__foot">
          {failed && !center.standby ? <ClusterButton size="compact" variant="secondary" busy={actions.pending === "retry-all"} disabled={Boolean(actions.pending)} onClick={() => void actions.run("retry-all", () => retryAllTransfers(center))}>Retry failed</ClusterButton> : null}
          <ClusterButton size="compact" variant="quiet" onClick={() => { setOpen(false); openDownloadsPage(); }}><ClusterIcon name="download" />Apps & plugins</ClusterButton>
          <ClusterButton size="compact" variant="primary" onClick={() => { setOpen(false); openTransfersPage(); }}>Open Transfers{center.done.length ? ` · ${center.done.length} done` : ""}</ClusterButton>
        </footer>
      </ClusterFloatingSurface>
    </div>
  );
}
