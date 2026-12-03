import type { TransferRatePoint } from "../features/shell/transfer-telemetry";
import { formatTransferRate } from "../features/shell/transfer-telemetry";

const W = 600;
const H = 100;

function niceScale(max: number) {
  const floor = 64 * 1024;
  const value = Math.max(floor, max);
  const magnitude = 2 ** Math.ceil(Math.log2(value));
  return magnitude * 0.75 >= value ? magnitude * 0.75 : magnitude;
}

function shape(points: readonly TransferRatePoint[], key: "upBps" | "downBps", scale: number, slots: number) {
  const offset = slots - points.length;
  const coords = points.map((point, index) => {
    const x = (offset + index) / Math.max(1, slots - 1) * W;
    const y = H - Math.min(point[key], scale) / scale * H;
    return [x, y] as const;
  });
  const line = coords.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = coords.length ? `${line} L${coords[coords.length - 1][0].toFixed(1)},${H} L${coords[0][0].toFixed(1)},${H} Z` : "";
  return { line, area };
}

/** Download (filled) and upload (line) speed for this window's session. Samples come from the transfer store. */
export function TransferRateChart({ samples, compact = false, slots = 90 }: { samples: readonly TransferRatePoint[]; compact?: boolean; slots?: number }) {
  const visible = samples.slice(-slots);
  const scale = niceScale(Math.max(0, ...visible.flatMap((point) => [point.upBps, point.downBps])));
  const down = shape(visible, "downBps", scale, slots);
  const up = shape(visible, "upBps", scale, slots);
  return <div className={`tx-chart${compact ? " is-compact" : ""}`} role="img"
    aria-label={visible.length > 1 ? `Download and upload speed for the last ${visible.length} samples, up to ${formatTransferRate(scale)}` : "No transfer speed recorded yet"}>
    {!compact ? <span className="tx-chart__scale" aria-hidden="true"><i>{formatTransferRate(scale)}</i><i>{formatTransferRate(scale / 2)}</i><i /></span> : null}
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <line className="tx-chart__grid" x1="0" x2={W} y1={H / 2} y2={H / 2} />
      {visible.length > 1 ? <>
        {visible.some((point) => point.downBps > 0) ? <><path className="tx-chart__down-area" d={down.area} /><path className="tx-chart__down" d={down.line} /></> : null}
        {visible.some((point) => point.upBps > 0) ? <path className="tx-chart__up" d={up.line} /> : null}
      </> : null}
    </svg>
  </div>;
}
