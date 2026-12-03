import { useState, useSyncExternalStore } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterSelect } from "../../components/ClusterSelect";
import { useClusterActionFlight } from "../../components/useClusterActionFlight";
import { getTransferPolicy, setTransferPolicy, subscribeTransferPolicy } from "../../core/transfer-policy";
import { formatTransferBytes, formatTransferRate, transferDuration } from "../shell/transfer-telemetry";
import { reclaimNativeQueue, runTransferCommand, transferCommandLabel, type TransferCenter } from "./transfer-activity";
import type { TransferCommand, TransferRow } from "./transfer-rows";

export function useTransferActions() {
  const { pending, begin, finish, isExecuting } = useClusterActionFlight();
  const [error, setError] = useState("");
  async function run(id: string, action: () => unknown) {
    if (!begin(id)) return;
    setError("");
    try {
      // The callback executes in the original user gesture, including OS actions.
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The transfer action failed. Please retry.");
    } finally {
      finish(id);
    }
  }
  return { pending, error, run, isExecuting };
}
export type TransferActions = ReturnType<typeof useTransferActions>;

const COMMAND_ICON: Partial<Record<TransferCommand, ClusterIconName>> = { pause: "pause", resume: "play", cancel: "close", remove: "trash", retry: "refresh" };

export function TransferCommands({ row, actions }: { row: TransferRow; actions: TransferActions }) {
  return <div className="tx-row__commands">
    {row.commands.map((command) => {
      const label = transferCommandLabel(row, command);
      const run = () => void actions.run(`${command}:${row.key}`, () => runTransferCommand(row, command));
      const icon = COMMAND_ICON[command];
      // Recovery actions keep a word; routine ones are icons with a tooltip.
      return command === "retry" || command === "open" || !icon || row.labels?.[command]
        ? <ClusterButton key={command} size="compact" variant={command === "retry" || command === "open" ? "secondary" : "quiet"} disabled={Boolean(actions.pending)} busy={actions.pending === `${command}:${row.key}`} onClick={run}>{label}</ClusterButton>
        : <ClusterIconButton key={command} size="compact" label={`${label} ${row.name}`} disabled={Boolean(actions.pending)} onClick={run}><ClusterIcon name={icon} /></ClusterIconButton>;
    })}
  </div>;
}

export function DirectionGlyph({ row }: { row: TransferRow }) {
  return <span className="tx-glyph" data-direction={row.direction} data-phase={row.phase} aria-hidden="true">
    <ClusterIcon name={row.phase === "attention" ? "warning" : row.phase === "done" ? "check" : row.direction === "upload" ? "upload" : "download"} />
  </span>;
}

export function relativeTime(at?: number) {
  if (!at) return "";
  const seconds = Math.max(0, (Date.now() - at) / 1000);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function byteProgress(row: TransferRow) {
  if (row.totalBytes === null) return row.doneBytes !== null ? formatTransferBytes(row.doneBytes) : "";
  if (row.doneBytes === null || row.phase === "done") return formatTransferBytes(row.totalBytes);
  return `${formatTransferBytes(row.doneBytes)} of ${formatTransferBytes(row.totalBytes)}`;
}

/** One line in the Transfers list: name and status, progress, speed, time left, commands. */
export function TransferRowItem({ row, actions }: { row: TransferRow; actions: TransferActions }) {
  const active = row.phase === "moving" || row.phase === "processing";
  return <article className="tx-row" data-phase={row.phase}>
    <DirectionGlyph row={row} />
    <div className="tx-row__name">
      <strong title={row.name}>{row.name}</strong>
      <span>{row.status}{row.note ? <> · <em>{row.note}</em></> : null}</span>
      {row.error ? <small role="alert">{row.error}</small> : null}
    </div>
    <div className="tx-row__progress">
      {row.phase !== "done" && row.percent !== null ? <div className="tx-bar" data-phase={row.phase} data-direction={row.direction}><i style={{ width: `${row.percent}%` }} /></div> : null}
      <span>{byteProgress(row)}{row.phase !== "done" && row.percent !== null ? ` · ${row.percent}%` : ""}</span>
    </div>
    <span className="tx-row__speed">{active && row.bps !== null ? formatTransferRate(row.bps) : ""}</span>
    <span className="tx-row__time">{row.phase === "done" ? relativeTime(row.completedAt) : row.eta !== null ? transferDuration(row.eta) : ""}</span>
    <TransferCommands row={row} actions={actions} />
  </article>;
}

/** Desktop queue problems and the last failed action. Rendered wherever transfers are managed. */
export function TransferAlerts({ center, actions }: { center: TransferCenter; actions: TransferActions }) {
  return <>
    {center.standby && !center.journalInvalid ? <p className="tx-alert" data-tone="info">
      <span>Another Desktop window is managing these transfers. This window is read-only.</span>
      <ClusterButton size="compact" variant="secondary" disabled={Boolean(actions.pending)} onClick={() => void actions.run("claim-native-queue", () => reclaimNativeQueue("standby"))}>Take over</ClusterButton>
    </p> : null}
    {center.journalWriteFailed ? <p className="tx-alert" role="alert">
      <span>The Desktop could not save transfer progress, so all Desktop transfers are held. Your previous journal and retained files have not been deleted. Check disk space and permissions, then reload the queue.</span>
      <ClusterButton size="compact" variant="secondary" disabled={Boolean(actions.pending)} onClick={() => void actions.run("retry-native-journal", () => reclaimNativeQueue("journal"))}>Retry journal</ClusterButton>
    </p> : null}
    {center.journalInvalid ? <p className="tx-alert" role="alert"><span>The Desktop transfer journal is unreadable, so the queue is read-only. The original file is preserved; repair it from a trusted backup. Do not delete the retained transfer files.</span></p> : null}
    {center.serverHeld && center.activeCount ? <p className="tx-alert" data-tone="info"><span>Transfers are held until the server is reachable and writable.</span></p> : null}
    {actions.error ? <p className="tx-alert" role="alert"><span>{actions.error}</span></p> : null}
  </>;
}

/** Browser disk-stream tuning. Desktop transfers use their own scheduler. */
export function BrowserTransferSettings() {
  const policy = useSyncExternalStore(subscribeTransferPolicy, getTransferPolicy, getTransferPolicy);
  return <div className="tx-settings">
    <label>Parallel downloads
      <ClusterSelect ariaLabel="Parallel browser disk downloads" value={String(policy.concurrentDiskDownloads)}
        onChange={(value) => setTransferPolicy({ concurrentDiskDownloads: Number(value) })}
        options={[{ value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }]} />
    </label>
    <label>Speed limit
      <ClusterSelect ariaLabel="Browser download speed limit" value={String(policy.maxDownloadMiBPerSecond)}
        onChange={(value) => setTransferPolicy({ maxDownloadMiBPerSecond: Number(value) })}
        options={[{ value: "0", label: "Unlimited" }, { value: "5", label: "5 MiB/s" }, { value: "20", label: "20 MiB/s" }, { value: "50", label: "50 MiB/s" }, { value: "100", label: "100 MiB/s" }]} />
    </label>
    <label>Reconnect attempts
      <ClusterSelect ariaLabel="Browser download retry attempts" value={String(policy.maxRetries)}
        onChange={(value) => setTransferPolicy({ maxRetries: Number(value) })}
        options={[{ value: "0", label: "Off" }, { value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }, { value: "5", label: "5" }]} />
    </label>
    <label>Priority
      <ClusterSelect ariaLabel="Browser download queue priority" value={policy.priority}
        onChange={(value) => setTransferPolicy({ priority: value as "interactive" | "normal" | "background" })}
        options={[{ value: "interactive", label: "High" }, { value: "normal", label: "Normal" }, { value: "background", label: "Low" }]} />
    </label>
    <small>Applies to browser downloads. Desktop transfers use their own queue.</small>
  </div>;
}
