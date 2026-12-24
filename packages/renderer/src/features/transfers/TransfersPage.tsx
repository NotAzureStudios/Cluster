import { useRef, useState, type ReactNode } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterFloatingSurface } from "../../components/ClusterFloatingSurface";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { TransferRateChart } from "../../components/TransferRateChart";
import { formatTransferBytes, formatTransferRate, transferDuration } from "../shell/transfer-telemetry";
import { clearCompletedTransfers, openDownloadsPage, retryAllTransfers, useTransferCenter } from "./transfer-activity";
import type { TransferRow } from "./transfer-rows";
import { BrowserTransferSettings, byteProgress, DirectionGlyph, TransferAlerts, TransferCommands, TransferRowItem, useTransferActions, type TransferActions } from "./TransferParts";
import "./transfers.css";

function Section({ title, rows, actions, action }: { title: string; rows: TransferRow[]; actions: TransferActions; action?: ReactNode }) {
  if (!rows.length) return null;
  return <section className="tx-section" aria-label={title}>
    <header><h2>{title}</h2><span>{rows.length}</span>{action}</header>
    {rows.map((row) => <TransferRowItem key={row.key} row={row} actions={actions} />)}
  </section>;
}

function NowTransferring({ row, actions }: { row: TransferRow | null; actions: TransferActions }) {
  if (!row) return <div className="tx-now is-empty"><ClusterIcon name="check" /><div><strong>Nothing transferring</strong><span>Uploads and downloads appear here with their speed and time left.</span></div></div>;
  return <div className="tx-now" data-phase={row.phase} data-direction={row.direction}>
    <DirectionGlyph row={row} />
    <div className="tx-now__body">
      <div className="tx-now__title"><strong title={row.name}>{row.name}</strong><span>{row.status}</span></div>
      <div className="tx-bar is-large" data-phase={row.phase} data-direction={row.direction}><i style={{ width: `${row.percent ?? 0}%` }} /></div>
      <div className="tx-now__facts">
        <span>{byteProgress(row)}</span>
        {row.percent !== null ? <b>{row.percent}%</b> : null}
        {row.bps !== null ? <span>{formatTransferRate(row.bps)}</span> : null}
        <span className="tx-now__eta">{row.eta !== null ? `${transferDuration(row.eta)} left` : row.phase === "processing" ? "Finishing up" : ""}</span>
      </div>
    </div>
    <TransferCommands row={row} actions={actions} />
  </div>;
}

/** Steam-style transfer manager: live speed graph, what's moving now, what's next, what finished. */
export function TransfersPage() {
  const center = useTransferCenter();
  const actions = useTransferActions();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLButtonElement | null>(null);
  const others = center.moving.filter((row) => row !== center.current);
  const clearable = center.done.some((row) => row.commands.includes("remove"));
  return <main className="tx-page" aria-label="Transfers" aria-busy={Boolean(actions.pending)}>
    <ToolPageHeader title="Transfers" icon="download" actions={<>
      {center.attention.some((row) => row.commands.includes("retry")) && !center.standby
        ? <ClusterButton size="compact" variant="secondary" busy={actions.pending === "retry-all"} disabled={Boolean(actions.pending)} onClick={() => void actions.run("retry-all", () => retryAllTransfers(center))}>Retry failed</ClusterButton> : null}
      <ClusterButton size="compact" variant="secondary" onClick={openDownloadsPage}><ClusterIcon name="download" />Apps & plugins</ClusterButton>
      <ClusterIconButton ref={settingsRef} label="Download settings" selected={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}><ClusterIcon name="settings" /></ClusterIconButton>
    </>} />
    <ClusterFloatingSurface open={settingsOpen} anchorRef={settingsRef} placement="bottom-end" mobileMode="sheet" className="tx-settings-popover" label="Download settings" onDismiss={() => setSettingsOpen(false)}>
      <BrowserTransferSettings />
    </ClusterFloatingSurface>

    <section className="tx-hero" aria-label="Network activity">
      <TransferRateChart samples={center.points} />
      <dl className="tx-stats">
        <div data-kind="down"><dt>Download</dt><dd>{formatTransferRate(center.downBps)}</dd></div>
        <div data-kind="up"><dt>Upload</dt><dd>{formatTransferRate(center.upBps)}</dd></div>
        <div><dt>Peak</dt><dd>{formatTransferRate(center.peakBps)}</dd></div>
        <div><dt>This session</dt><dd>{formatTransferBytes(center.sessionDown + center.sessionUp)}</dd></div>
        <div><dt>Time left</dt><dd>{center.eta !== null ? transferDuration(center.eta) : "—"}</dd></div>
      </dl>
    </section>

    <NowTransferring row={center.current} actions={actions} />
    <TransferAlerts center={center} actions={actions} />

    <div className="tx-sections">
      <Section title="In progress" rows={others} actions={actions} />
      <Section title="Needs attention" rows={center.attention} actions={actions} />
      <Section title="Up next" rows={center.upNext} actions={actions} />
      <Section title="Completed" rows={center.done} actions={actions}
        action={clearable ? <ClusterButton size="compact" variant="quiet" disabled={Boolean(actions.pending)} onClick={() => void actions.run("clear-completed", () => clearCompletedTransfers(center))}>Clear</ClusterButton> : null} />
    </div>
  </main>;
}

export default TransfersPage;
