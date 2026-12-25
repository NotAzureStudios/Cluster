import { useEffect, useMemo, useRef, useState } from "react";
import type { MediaConversionGroup, MediaConversionPreset, MediaConversionSourceKind } from "@cluster/shared";
import { api } from "../../core/api";
import { startVisibleJobPolling } from "../../core/visible-job-polling";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { runtimeStyle } from "../../core/runtime-style";
import "./convert-dialog.css";

export type ConvertSource = { kind: MediaConversionSourceKind; id: string; name: string };
export type ConvertedOutput = { kind: MediaConversionSourceKind; id: string; projectId: string | null; title: string; inPlace?: boolean };

type PresetRow = MediaConversionPreset & { available: boolean; runOnUpload: boolean; uploadInPlace: boolean };
type PresetPayload = { presets: PresetRow[]; groups: MediaConversionGroup[]; gpu: { encoders: string[] }; canConvert: boolean; canReplace: boolean; canManageUploadRules: boolean };
type UploadRule = { presetId: string; inPlace: boolean };
type JobPayload = { operation: { id: string; status: string; progress: number; progressMessage?: string | null; lastError?: string | null }; result: { output?: ConvertedOutput; inPlace?: boolean; acceleration?: string | null; notes?: string[]; stale?: boolean } | null };

const GROUP_LABELS: Record<string, string> = { video: "Video", audio: "Audio", image: "Image", "3d": "3D" };
const ENCODER_LABELS: Record<string, string> = { nvenc: "NVIDIA GPU", qsv: "Intel Quick Sync", amf: "AMD GPU", videotoolbox: "Apple GPU", software: "CPU" };

/** "1:23.5", "83", "1:02:03" -> seconds. Empty is no trim. */
export function parseTimecode(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const parts = text.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part) || part < 0) || parts.length > 3) return NaN;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

/**
 * The Convert menu: pick a preset, optionally trim, and Cluster makes a
 * converted copy next to the original. Admins can also make a preset run
 * on every fitting upload.
 */
export function ConvertDialog({ source, onClose, onConverted, onOpen, attachHint = false }: {
  source: ConvertSource;
  /** onConverted attaches the copy somewhere, so the dialog should stay open until it's done. */
  attachHint?: boolean;
  onClose: () => void;
  /** Called once with the new file (e.g. to attach it to the same card). */
  onConverted?: (output: ConvertedOutput) => void | Promise<void>;
  onOpen?: (output: ConvertedOutput) => void;
}) {
  const [payload, setPayload] = useState<PresetPayload | null>(null);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [job, setJob] = useState<JobPayload | null>(null);
  const [ruleBusy, setRuleBusy] = useState("");
  const [inPlace, setInPlace] = useState(false);
  const reported = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ kind: source.kind, id: source.id });
    api<PresetPayload>(`/api/media/conversions/presets?${params.toString()}`)
      .then((next) => { if (cancelled) return; setPayload(next); setSelected(next.presets.find((preset) => preset.available)?.id || ""); })
      .catch((reason) => { if (!cancelled) setLoadError(reason instanceof Error ? reason.message : "Couldn't load conversions."); });
    return () => { cancelled = true; };
  }, [source.kind, source.id]);

  const preset = payload?.presets.find((entry) => entry.id === selected) || null;
  const grouped = useMemo(() => (payload?.groups || []).map((group) => ({ group, presets: (payload?.presets || []).filter((entry) => entry.group === group) })).filter((entry) => entry.presets.length), [payload]);
  const operationId = job?.operation.id;
  const finished = job ? ["succeeded", "failed", "dead-letter", "cancelled"].includes(job.operation.status) : false;

  useEffect(() => {
    if (!operationId || finished) return;
    let disposed = false;
    const refresh = async () => {
      const next = await api<JobPayload>(`/api/media/conversions/${encodeURIComponent(operationId)}`);
      if (!disposed) setJob(next);
    };
    const stop = startVisibleJobPolling(refresh, 1500);
    return () => { disposed = true; stop(); };
  }, [operationId, finished]);

  useEffect(() => {
    const output = job?.result?.output;
    if (job?.operation.status !== "succeeded" || !output || reported.current) return;
    reported.current = true;
    void Promise.resolve(onConverted?.(output)).catch(() => undefined);
  }, [job, onConverted]);

  const startSeconds = parseTimecode(start);
  const endSeconds = parseTimecode(end);
  const rangeInvalid = Number.isNaN(startSeconds) || Number.isNaN(endSeconds) || (startSeconds != null && endSeconds != null && endSeconds <= startSeconds);

  async function convert() {
    if (!preset || busy || rangeInvalid) return;
    setBusy(true);
    setError("");
    try {
      const response = await api<{ operation: { id: string; status: string } }>("/api/media/conversions", {
        method: "POST",
        body: JSON.stringify({ source: { kind: source.kind, id: source.id }, presetId: preset.id, inPlace, ...(preset.supportsRange ? { startSeconds, endSeconds } : {}) }),
      });
      setJob({ operation: { id: response.operation.id, status: "queued", progress: 0, progressMessage: "Waiting to start" }, result: null });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't start the conversion.");
    } finally {
      setBusy(false);
    }
  }

  async function setRunOnUpload(entry: PresetRow, enabled: boolean, replaceUpload = false) {
    setRuleBusy(entry.id);
    setError("");
    try {
      const result = await api<{ rules: UploadRule[] }>(`/api/media/conversions/upload-rules/${encodeURIComponent(entry.id)}`, { method: "PUT", body: JSON.stringify({ enabled, inPlace: replaceUpload }) });
      setPayload((current) => current ? { ...current, presets: current.presets.map((row) => {
        const rule = result.rules.find((item) => item.presetId === row.id);
        return { ...row, runOnUpload: Boolean(rule), uploadInPlace: Boolean(rule?.inPlace) };
      }) } : current);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't change the upload setting.");
    } finally {
      setRuleBusy("");
    }
  }

  const gpuNote = payload?.gpu.encoders.length ? `Video runs on the ${ENCODER_LABELS[payload.gpu.encoders[0]] || payload.gpu.encoders[0]} when it can.` : "No GPU encoder found, so video runs on the CPU.";

  return <ClusterModal open onClose={busy ? undefined : onClose} className="modal panel convert-dialog" ariaLabel={`Convert ${source.name}`}>
    <header className="convert-dialog__head">
      <div><h2>Convert</h2><span title={source.name}>{source.name}</span></div>
      <ClusterButton variant="quiet" size="compact" onClick={onClose} disabled={busy}>{job ? "Done" : "Cancel"}</ClusterButton>
    </header>

    {loadError ? <p className="convert-dialog__error" role="alert">{loadError}</p> : null}
    {!payload && !loadError ? <p className="convert-dialog__muted">Loading conversions…</p> : null}
    {payload && !payload.presets.length ? <p className="convert-dialog__muted">There's nothing to convert this file to yet.</p> : null}

    {job ? <ConvertProgress job={job} onOpen={onOpen} attaches={Boolean(onConverted && attachHint)} /> : payload?.presets.length ? <>
      <div className="convert-dialog__list" role="radiogroup" aria-label="Conversion">
        {grouped.map(({ group, presets }) => <section key={group}>
          <h3>{GROUP_LABELS[group] || group}</h3>
          {presets.map((entry) => <div key={entry.id} className="convert-dialog__row" data-selected={entry.id === selected ? "true" : "false"}>
            <button type="button" role="radio" aria-checked={entry.id === selected} disabled={!entry.available} onClick={() => setSelected(entry.id)} title={entry.available ? entry.description : "This server is missing the tool for this conversion."}>
              <span className="convert-dialog__radio" aria-hidden="true" />
              <span className="convert-dialog__copy"><b>{entry.label}{entry.usesGpu ? <em>GPU</em> : null}{entry.runOnUpload ? <em className="auto">On upload</em> : null}</b><small>{entry.available ? entry.description : "Needs FFmpeg on the server."}</small></span>
            </button>
          </div>)}
        </section>)}
      </div>

      {preset?.supportsRange ? <div className="convert-dialog__range">
        <label><span>Start</span><ClusterTextInput value={start} onChange={(event) => setStart(event.target.value)} placeholder="0:00" inputMode="decimal" aria-label="Start time" /></label>
        <label><span>End</span><ClusterTextInput value={end} onChange={(event) => setEnd(event.target.value)} placeholder="End" inputMode="decimal" aria-label="End time" /></label>
        <small>{rangeInvalid ? "Use minutes:seconds, with the end after the start." : "Optional. Leave empty to convert the whole file."}</small>
      </div> : null}

      {preset && payload.canReplace ? <ClusterToggle className="convert-dialog__auto" checked={inPlace} onCheckedChange={setInPlace}
        label="Replace the original" description="The converted file becomes the current version. Links, comments and history stay, and the old file goes to Trash." /> : null}

      {preset && payload.canManageUploadRules ? <ClusterToggle className="convert-dialog__auto" checked={preset.runOnUpload} disabled={ruleBusy === preset.id} onCheckedChange={(checked) => void setRunOnUpload(preset, checked, inPlace)}
        label="Also run on upload" description={preset.runOnUpload
          ? preset.uploadInPlace ? "New files that fit are replaced with this format. Their originals go to Trash." : "New files that fit get this copy too."
          : inPlace ? "Replace every new file that fits with this format, too." : `Every new ${GROUP_LABELS[preset.group]?.toLowerCase() || ""} file that fits gets this copy too.`} /> : null}

      {error ? <p className="convert-dialog__error" role="alert">{error}</p> : null}
      <footer className="convert-dialog__foot">
        <small>{preset?.group === "video" ? gpuNote : inPlace ? "The old file stays in Trash for the usual Trash period." : "The original stays as it is. The copy is saved next to it."}</small>
        <ClusterButton variant={inPlace ? "danger" : "primary"} busy={busy} disabled={!preset || !preset.available || (inPlace ? !payload.canReplace : !payload.canConvert) || rangeInvalid} onClick={() => void convert()} title={payload.canConvert ? undefined : "You need permission to add files here."}>{inPlace ? "Convert and replace" : "Convert"}</ClusterButton>
      </footer>
    </> : null}
  </ClusterModal>;
}

function ConvertProgress({ job, onOpen, attaches }: { job: JobPayload; onOpen?: (output: ConvertedOutput) => void; attaches: boolean }) {
  const status = job.operation.status;
  const output = job.result?.output;
  if (status === "succeeded" && job.result?.stale) return <p className="convert-dialog__muted">The file changed before it could be converted. Try again on the new version.</p>;
  if (status === "succeeded" && output) return <div className="convert-dialog__done">
    <p><b>{job.result?.inPlace ? `Replaced. ${output.title} is now the converted file, and the original is in Trash.` : `Saved as ${output.title}`}</b>{job.result?.acceleration ? <span> · {ENCODER_LABELS[job.result.acceleration] || job.result.acceleration}</span> : null}</p>
    {job.result?.notes?.length ? <small>{job.result.notes.join(" · ")}</small> : null}
    {onOpen ? <ClusterButton variant="secondary" size="compact" onClick={() => onOpen(output)}>Open</ClusterButton> : null}
  </div>;
  if (["failed", "dead-letter", "cancelled"].includes(status)) return <p className="convert-dialog__error" role="alert">{status === "cancelled" ? "The conversion was cancelled." : `The conversion failed. ${String(job.operation.lastError || "").slice(0, 300)}`}</p>;
  const progress = Math.max(2, Math.min(100, Number(job.operation.progress || 0)));
  return <div className="convert-dialog__progress" role="status" aria-live="polite">
    <div className="convert-dialog__bar"><span style={runtimeStyle({ width: `${progress}%` })} /></div>
    <small>{job.operation.progressMessage || (status === "queued" ? "Waiting to start" : "Converting")} · {progress}%</small>
    <small className="convert-dialog__muted">{attaches ? "Keep this open to attach the copy here. If you close it, the copy is still saved next to the original." : "You can close this. The copy will appear next to the original when it's ready."}</small>
  </div>;
}
