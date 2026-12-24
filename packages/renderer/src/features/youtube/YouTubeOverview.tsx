import { useMemo, useState, type ReactNode } from "react";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { Columns, duration, SOURCE, type ChannelReport } from "./YouTubeAnalyticsTabs";
import { HourBars, Ring, sourceColor, Sparkline, StackedArea, type Line } from "./YouTubeCharts";
import { compact } from "./YouTubeInsights";
import { shortDate, type Analytics, type Live, type Tab } from "./youtube-types";

const ordinal = (value: number) => `${value}${value % 100 >= 11 && value % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][value % 10] || "th"}`;
const age = (hours: number) => hours < 48 ? `${Math.max(1, hours)} hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} days`;
const change = (now: number, before: number | undefined | null) => before ? Math.round(((now - before) / Math.abs(before)) * 100) : null;

/** What happened, in a sentence, with the number that matters first. */
function Headline({ analytics, live, onOpen, onTab }: { analytics: Analytics; live: Live | null; onOpen: (videoId: string) => void; onTab: (tab: Tab) => void }) {
  const { current, previous } = analytics.totals;
  const delta = change(current.views, previous?.views);
  const ranking = live?.ranking;
  const parts: ReactNode[] = [];
  parts.push(delta == null ? <><b>{compact(current.views)} views</b>{analytics.days ? ` in ${analytics.days === 365 ? "a year" : `${analytics.days} days`}` : " so far"}</>
    : delta === 0 ? <>Views are <b>level</b> with the {analytics.days} days before</> : <>Views are <b data-tone={delta > 0 ? "up" : "down"}>{delta > 0 ? "up" : "down"} {Math.abs(delta)}%</b> on the {analytics.days === 365 ? "year" : `${analytics.days} days`} before</>);
  if (ranking) parts.push(<>the latest {ranking.short ? "Short" : "video"} is <button type="button" onClick={() => onOpen(ranking.videoId)}>{ordinal(ranking.rank)} of {ranking.of}</button></>);
  if (analytics.questions) parts.push(<><button type="button" onClick={() => onTab("comments")}>{analytics.questions} question{analytics.questions === 1 ? "" : "s"}</button> to answer</>);
  return <p className="yt__headline">{parts.map((part, index) => <span key={index}>{index ? (index === parts.length - 1 ? " and " : ", ") : ""}{part}</span>)}.</p>;
}

function Kpi({ label, value, delta, note, children }: { label: string; value: string; delta?: number | null; note?: string; children?: ReactNode }) {
  return <div className="yt__kpi"><div><small>{label}</small><b>{value}</b>
    {delta != null ? <span data-tone={delta > 0 ? "up" : delta < 0 ? "down" : "flat"}>{delta > 0 ? "▲" : delta < 0 ? "▼" : ""} {Math.abs(delta)}%</span> : note ? <span>{note}</span> : null}</div>{children}</div>;
}

/** The chart first and biggest, the numbers that explain it beside it, then what's happening now. */
export function ChannelOverview({ analytics, report, live, onOpen, onTab, children }: { analytics: Analytics; report: ChannelReport | null; live: Live | null; onOpen: (videoId: string) => void; onTab: (tab: Tab) => void; children: ReactNode }) {
  const [metric, setMetric] = useState<"views" | "watchMinutes" | "subscribers">("views");
  const { current, previous } = analytics.totals;
  const unit = analytics.series[0]?.unit || "day";
  const days = analytics.series.map((row) => row.day);
  const split = report?.trafficDaily;
  const lines = useMemo<Line[]>(() => {
    if (!split?.sources.length) return [];
    // Sources without a color of their own are drawn as one "Other".
    const other = new Array<number>(split.days.length).fill(0);
    const named = split.sources.flatMap((entry) => {
      const color = sourceColor(entry.source);
      if (color !== "var(--yt-other)") return [{ key: entry.source, label: SOURCE(entry.source), color, values: entry.views }];
      entry.views.forEach((value, index) => { other[index] += value; });
      return [];
    }).sort((a, b) => a.color.localeCompare(b.color));
    return [...named, ...(other.some(Boolean) ? [{ key: "OTHER", label: "Other", color: "var(--yt-other)", values: other }] : [])];
  }, [split]);
  const impressions = analytics.videos.reduce((sum, video) => sum + video.impressions28d, 0);
  const clicked = impressions ? analytics.videos.reduce((sum, video) => sum + video.impressions28d * video.ctr28d, 0) / impressions : 0;
  const watched = Number(report?.totals?.averageViewPercentage) || 0;
  const hours = (value: number) => `${compact(Math.round(value / 60))} h`;
  return <>
    <Headline analytics={analytics} live={live} onOpen={onOpen} onTab={onTab} />
    <div className="yt__hero">
      <section className="yt__panel yt__herochart">
        <header>
          <div className="yt__herototal"><b>{metric === "views" ? compact(current.views) : metric === "watchMinutes" ? `${compact(current.watchHours)} h` : `${current.subscribers >= 0 ? "+" : ""}${compact(current.subscribers)}`}</b>
            <small>{unit === "day" ? "" : unit === "week" ? "By week, " : "By month, "}{unit === "day" ? "Through" : "through"} {shortDate(`${analytics.lastDay}T12:00:00`)}</small></div>
          <ClusterSegmentedControl label="Chart" value={metric} onChange={setMetric} options={[{ value: "views", label: "Views" }, { value: "watchMinutes", label: "Watch time" }, { value: "subscribers", label: "Subscribers" }]} />
        </header>
        {metric === "subscribers" ? <Columns rows={analytics.series.map((row) => ({ day: row.day, value: row.subscribers }))} unit={unit} format={compact} />
          : metric === "views" && lines.length && split ? <StackedArea key="split" days={split.days} unit={split.unit} lines={lines} label="Views by source" />
          : days.length > 1 ? <StackedArea key={metric} days={days} unit={unit} lines={[{ key: metric, label: metric === "views" ? "Views" : "Watch time", color: "var(--yt-s1)", values: analytics.series.map((row) => row[metric]) }]} format={metric === "views" ? compact : hours} label={metric === "views" ? "Views" : "Watch time"} />
          : <p className="muted">No daily numbers yet.</p>}
      </section>
      <div className="yt__kpis">
        <Kpi label="Watch time" value={`${compact(current.watchHours)} h`} delta={change(current.watchHours, previous?.watchHours)}><Sparkline values={analytics.series.map((row) => row.watchMinutes)} /></Kpi>
        <Kpi label="Subscribers" value={`${current.subscribers >= 0 ? "+" : ""}${compact(current.subscribers)}`} delta={change(current.subscribers, previous?.subscribers)}><Sparkline values={analytics.series.map((row) => row.subscribers)} /></Kpi>
        <Kpi label="Average viewed" value={watched ? `${Math.round(watched)}%` : "—"} note={`${duration(current.avgViewSeconds)} a view`}>{watched ? <Ring percent={watched} /> : null}</Kpi>
        <Kpi label="Click-through" value={clicked ? `${clicked.toFixed(1)}%` : "—"} note={impressions ? `${compact(impressions)} shown, 28 days` : "28 days"} />
      </div>
    </div>
    <div className="yt__now">
      <LivePanel live={live} onOpen={onOpen} />
      {live?.ranking ? <RankingPanel ranking={live.ranking} onOpen={onOpen} /> : null}
    </div>
    {children}
  </>;
}

function LivePanel({ live, onOpen }: { live: Live | null; onOpen: (videoId: string) => void }) {
  if (!live) return <section className="yt__panel"><header><strong>Last 48 hours</strong></header><p className="muted">Loading…</p></section>;
  const partial = live.since && Date.now() - new Date(live.since).getTime() < 48 * 3_600_000;
  return <section className="yt__panel">
    <header><strong>Last 48 hours</strong><small>{partial ? `Counting since ${new Date(live.since!).toLocaleString(undefined, { weekday: "short", hour: "numeric" })}` : "Counted hourly"}</small></header>
    {!live.since ? <p className="muted">Counting starts at the next hourly check.</p> : <>
      <div className="yt__herototal"><b>{compact(live.total48)}</b><small>views</small></div>
      <HourBars hours={live.hours} />
      {live.top.length ? <ol className="yt__ranked">{live.top.map((row) => <li key={row.videoId}><button type="button" onClick={() => onOpen(row.videoId)}>{row.thumbnailUrl ? <img src={row.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="yt__thumb" />}<span>{row.title}</span><b>{compact(row.views)}</b></button></li>)}</ol> : null}
    </>}
  </section>;
}

/** The newest upload against the ones before it, each at the age it is now. */
function RankingPanel({ ranking, onOpen }: { ranking: NonNullable<Live["ranking"]>; onOpen: (videoId: string) => void }) {
  const peak = Math.max(1, ...ranking.rows.map((row) => row.views));
  return <section className="yt__panel">
    <header><strong>Latest {ranking.short ? "Short" : "video"}</strong><small>First {age(ranking.ageHours)} of each</small></header>
    <div className="yt__herototal"><b>{ordinal(ranking.rank)}</b><small>of {ranking.of}</small></div>
    <ol className="yt__rankbars">{ranking.rows.map((row) => <li key={row.videoId} data-latest={row.videoId === ranking.videoId || undefined}>
      <button type="button" onClick={() => onOpen(row.videoId)} title={row.title}><span>{row.title}</span><i><i style={{ width: `${Math.max(1, (row.views / peak) * 100)}%` }} /></i><b title={row.estimated ? "Estimated from YouTube's 2-day and 7-day totals" : undefined}>{row.estimated ? "~" : ""}{compact(row.views)}</b></button>
    </li>)}</ol>
  </section>;
}
