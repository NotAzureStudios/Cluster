import { useCallback, useEffect, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { copyClusterText } from "../../core/clipboard";
import { duration } from "./YouTubeAnalyticsTabs";
import { problem } from "./channel-data";

type Line = { text: string; heading: boolean; at: number; end: number; matched: boolean; watching: number | null; lost: number | null };
type Match = { script: { id: string; noteId: string; title: string } | null; project: { id: string; name: string } | null; captions?: boolean; matched?: boolean; lines?: Line[]; chapters?: string };
/** More than this share of viewers gone in one line, past what the video loses in that time anyway, is worth a look. */
const STEEP = 0.02;

/** The script next to how many were still watching, so the line that lost them stands out. */
export function ScriptRetention({ videoId, canWrite, onChapters }: { videoId: string; canWrite: boolean; onChapters?: (chapters: string) => void }) {
  const [match, setMatch] = useState<Match | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [all, setAll] = useState(false), [copied, setCopied] = useState(false);
  const load = useCallback(async (captions: boolean) => { setBusy(true); setError(""); try { setMatch(await api<Match>(`/api/youtube/videos/${videoId}/script${captions ? "?captions=1" : ""}`)); } catch (cause) { setError(problem(cause)); } finally { setBusy(false); } }, [videoId]);
  useEffect(() => { void load(false); }, [load]);
  if (!match?.lines) return match?.project && !match.script ? null : error ? <section className="yt__panel"><header><strong>Where people left</strong></header><p className="muted">{error}</p></section> : null;
  const lines = match.lines, measured = lines.some((line) => line.lost !== null), total = lines[lines.length - 1]?.end || 1, rate = lines.reduce((sum, line) => sum + (line.lost || 0), 0) / total, extra = (line: Line) => (line.lost || 0) - rate * (line.end - line.at), worst = [...lines].filter((line) => line.lost !== null && extra(line) >= STEEP).sort((a, b) => extra(b) - extra(a)).slice(0, 5), shown = all ? lines : lines.slice(0, 40);
  return <section className="yt__panel ch-script"><header><strong>Where people left</strong><span>{match.matched ? <small>Timed from the captions</small> : match.captions ? <small title="What's said doesn't match this script closely, so the times are spread by length">Times are a guess</small> : canWrite ? <ClusterButton size="compact" variant="secondary" busy={busy} title="Reads the video's captions once" onClick={() => void load(true)}>Match to what was said</ClusterButton> : <small>Times are a guess</small>}
    {match.chapters ? <ClusterButton size="compact" variant="quiet" onClick={() => { if (onChapters) onChapters(match.chapters!); else void copyClusterText(match.chapters!).then(() => setCopied(true)); }}><ClusterIcon name={copied ? "check" : "list"} />{onChapters ? "Use as chapters" : copied ? "Copied" : "Copy chapters"}</ClusterButton> : null}</span></header>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {!measured ? <p className="muted">Not enough views yet to say where people leave.</p> : worst.length ? <p className="ch-worst">Biggest drop: <button type="button" onClick={() => { setAll(true); requestAnimationFrame(() => document.getElementById(`line-${lines.indexOf(worst[0]!)}`)?.scrollIntoView({ block: "center", behavior: "smooth" })); }}>{duration(worst[0]!.at)}</button>, {Math.round(worst[0]!.lost! * 100)}% left.</p> : <p className="ch-worst">No single line lost many people.</p>}
    <ol>{shown.map((line, index) => <li key={index} id={`line-${index}`} data-heading={line.heading || undefined} data-steep={worst.includes(line) || undefined}><time>{match.matched ? "" : "~"}{duration(line.at)}</time><p>{line.text}</p>{line.heading || line.watching === null ? <span /> : <span title={`${Math.round(line.watching * 100)}% still watching`}><i style={{ width: `${Math.min(100, line.watching * 100)}%` }} />{worst.includes(line) ? <b>−{Math.round((line.lost || 0) * 100)}%</b> : null}</span>}</li>)}</ol>
    {lines.length > shown.length ? <ClusterButton size="compact" variant="quiet" onClick={() => setAll(true)}>Show all {lines.length} lines</ClusterButton> : null}
  </section>;
}
