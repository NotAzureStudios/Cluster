import type { ReactNode } from "react";
import { InlineLoadingState } from "../../components/LoadingState";
import { compact, Delta, HourBars, LineChart, Sparkline, StackedArea, type Line } from "../../components/ClusterCharts";
import type { DashboardWidgetKey } from "../application/application-models";
import { hourTick, hoursLabel, trendLines, trendPath, trendSum, useReading, waitLabel, type HoursTrend, type TicketTrend, type Trend, type TrendDays, type WorkTrend } from "../trends/trend-data";
import { performanceLines, speedLabel, type PerformancePoint, slowestLine, type RecentSpeed } from "../trends/server-speed";
import { channelTrafficLines } from "../youtube/youtube-source-colors";
import { VideoTimeline, type Timeline } from "../youtube/YouTubeTimeline";
import { openChannelVideo } from "../youtube/youtube-navigation";
import type { Analytics, Live } from "../youtube/youtube-types";
import type { ChannelReport } from "../youtube/YouTubeAnalyticsTabs";
import { Card, type BuiltInHomeWidgetActions } from "./BuiltInHomeWidget";
import type { HomeWidgetConfig, HomeWidgetSize } from "./home-widget-model";
import { resolveHomeWidgetContext, type HomeWidgetRuntimeContext } from "./home-widget-runtime-policy";
import "./chart-home-widgets.css";

const CHART_WIDGETS = ["workTrend", "hoursTrend", "ticketTrend", "channelViews", "channelLive", "channelLatest", "videoSteps", "spendTrend", "serverTrend"] as const;
type ChartWidgetKey = (typeof CHART_WIDGETS)[number];
export const isChartWidget = (id: DashboardWidgetKey): id is ChartWidgetKey => (CHART_WIDGETS as readonly string[]).includes(id);

type Props = { id: ChartWidgetKey; size: HomeWidgetSize; config?: HomeWidgetConfig; runtimeContext?: HomeWidgetRuntimeContext; actions: BuiltInHomeWidgetActions };
const PERIOD: Record<TrendDays, string> = { "7": "7 days", "28": "28 days", "90": "90 days", "365": "a year" };
const periodOf = (config?: HomeWidgetConfig): TrendDays => config?.timeRange === "7d" || config?.timeRange === "today" ? "7" : config?.timeRange === "90d" ? "90" : "28";

/** The number and its change, then the shape of it: a trend line when small, the chart when there's room. */
function Figure({ size, value, label, delta, spark, children }: { size: HomeWidgetSize; value: ReactNode; label: string; delta?: ReactNode; spark: number[]; children: ReactNode }) {
  const head = <div className="hwc-head"><strong>{value}</strong><span>{label}{delta ? <> {delta}</> : null}</span></div>;
  return size === "small" ? <>{head}<Sparkline values={spark} className="hwc-spark" /></> : <div className="hwc" data-size={size}>{head}<div className="hwc-chart">{children}</div></div>;
}

function Body<T>({ reading, size, empty, children }: { reading: { data: T | null; error: string; loading: boolean }; size: HomeWidgetSize; empty: string | false; children: (data: T) => ReactNode }) {
  if (reading.loading) return <InlineLoadingState label="Loading" lines={size === "small" ? 2 : 3} className="hw-state" />;
  if (!reading.data) return <p className="hw-empty">{reading.error || "Couldn't load."}</p>;
  return empty ? <p className="hw-empty">{empty}</p> : <>{children(reading.data)}</>;
}

const nothing = (trend: Trend | null) => Boolean(trend && !trend.total && !trend.previous);

export function ChartHomeWidget(props: Props) {
  switch (props.id) {
    case "workTrend": case "hoursTrend": case "ticketTrend": return <TrendWidget {...props} id={props.id} />;
    case "channelViews": return <ChannelViews {...props} />;
    case "channelLive": case "channelLatest": return <ChannelNow {...props} id={props.id} />;
    case "videoSteps": return <VideoSteps {...props} />;
    case "spendTrend": return <SpendWidget {...props} />;
    case "serverTrend": return <ServerWidget {...props} />;
  }
}

function TrendWidget({ id, size, config, runtimeContext, actions }: Props & { id: "workTrend" | "hoursTrend" | "ticketTrend" }) {
  const days = periodOf(config);
  const context = config && runtimeContext ? resolveHomeWidgetContext(config, runtimeContext) : { kind: "studio" as const, id: null };
  const projectId = context.kind === "project" ? context.id || null : null;
  // Scoped to a project nobody has picked: show nothing rather than the whole studio.
  const unset = context.kind === "project" && !projectId;
  const path = unset ? null : trendPath(id === "workTrend" ? "work" : id === "hoursTrend" ? "hours" : "tickets", { days, projectId, ...(id === "hoursTrend" ? { scope: context.kind === "user" ? "me" as const : "studio" as const } : {}) });
  const reading = useReading<WorkTrend & HoursTrend & TicketTrend>(path);
  const data = reading.data;
  const title = id === "hoursTrend" && data?.scope === "me" ? "My hours" : undefined;
  const format = id === "hoursTrend" ? hoursLabel : compact;
  const label = `${id === "workTrend" ? "finished" : id === "hoursTrend" ? "logged" : "new"} in ${PERIOD[days]}`;
  const aside = !data ? undefined : id === "workTrend" ? `${compact(data.openNow)} open` : id === "ticketTrend" ? data.reply.median == null ? `${data.openNow} open` : `Reply ${waitLabel(data.reply.median)}` : undefined;
  return <Card id={id} size={size} title={title} count={size === "small" ? undefined : aside} onOpen={id === "workTrend" ? actions.projects : id === "hoursTrend" ? actions.scheduler : actions.tickets}>
    {unset ? <p className="hw-empty">Pick a project in this widget's options.</p> : <Body reading={reading} size={size} empty={nothing(data) && (id === "workTrend" ? "Nothing finished yet" : id === "hoursTrend" ? "No hours logged yet" : "No tickets yet")}>{(trend) =>
      <Figure size={size} value={format(trend.total)} label={label} delta={<Delta now={trend.total} before={trend.previous} good={id === "workTrend" ? "up" : "none"} />} spark={trendSum(trend)}>
        <StackedArea days={trend.days} unit={trend.unit} lines={trendLines(trend, id === "hoursTrend" ? 60 : 1)} format={id === "hoursTrend" ? hourTick : compact} label={label} size="small" legend={size === "large" || size === "xlarge"} />
      </Figure>}</Body>}
  </Card>;
}

/** This week against last, beside the clock's number. */
export function HoursSpark() {
  const { data } = useReading<HoursTrend>(trendPath("hours", { days: "7", scope: "me" }));
  return data?.total ? <Sparkline values={trendSum(data)} className="hwc-inline" /> : null;
}

/* ---- The channel --------------------------------------------------------- */

const useChannel = () => useReading<{ channels: Array<{ id: string; title: string }> }>("/api/youtube/overview");
const NO_CHANNEL = "No channel connected";

function ChannelViews({ id, size, config, actions }: Props) {
  const range = periodOf(config);
  const channels = useChannel();
  const channel = channels.data?.channels[0];
  const analytics = useReading<Analytics>(channel ? `/api/youtube/channels/${channel.id}/analytics?days=${range}` : null);
  const report = useReading<ChannelReport>(channel && size !== "small" ? `/api/youtube/channels/${channel.id}/insights?days=${range}` : null);
  const reading = channel ? analytics : channels;
  return <Card id={id} size={size} onOpen={actions.channels}><Body reading={reading as typeof analytics} size={size} empty={channels.data && !channel ? NO_CHANNEL : analytics.data && !analytics.data.series.length ? "No daily numbers yet" : false}>{(data) => {
    const split = channelTrafficLines(report.data?.trafficDaily);
    const plain: Line[] = [{ key: "views", label: "Views", color: "var(--cl-series-1)", values: data.series.map((row) => row.views) }];
    return <Figure size={size} value={compact(data.totals.current.views)} label={`views in ${PERIOD[range]}`} delta={<Delta now={data.totals.current.views} before={data.totals.previous?.views} />} spark={plain[0].values}>
      {split ? <StackedArea days={split.days} unit={split.unit} lines={split.lines} label="Views by source" size="small" legend={size === "large" || size === "xlarge"} />
        : <StackedArea days={data.series.map((row) => row.day)} unit={data.series[0].unit} lines={plain} label="Views" size="small" />}
    </Figure>;
  }}</Body></Card>;
}

function ChannelNow({ id, size, actions }: Props & { id: "channelLive" | "channelLatest" }) {
  const channels = useChannel();
  const channel = channels.data?.channels[0];
  const live = useReading<Live>(channel ? `/api/youtube/channels/${channel.id}/live` : null, 10 * 60_000);
  const open = (videoId: string) => { openChannelVideo(videoId); actions.channels(); };
  const reading = (channel ? live : channels) as typeof live;
  if (id === "channelLive") return <Card id={id} size={size} onOpen={actions.channels}><Body reading={reading} size={size} empty={channels.data && !channel ? NO_CHANNEL : live.data && !live.data.since ? "Counting starts at the next hourly check" : false}>{(data) =>
    <Figure size={size} value={compact(data.total48)} label={size === "small" ? "views" : "views in 48 hours"} spark={data.hours.map((hour) => hour.views)}><HourBars hours={data.hours} />
      {size === "large" ? <ul className="hw-rows">{data.top.slice(0, 3).map((row) => <li key={row.videoId}><button type="button" className="hw-row" onClick={() => open(row.videoId)}><span><strong>{row.title}</strong></span><em>{compact(row.views)}</em></button></li>)}</ul> : null}</Figure>}</Body></Card>;
  return <Card id={id} size={size} onOpen={actions.channels}><Body reading={reading} size={size} empty={channels.data && !channel ? NO_CHANNEL : live.data && !live.data.ranking ? "Needs two public videos to compare" : false}>{(data) => {
    const ranking = data.ranking!;
    const own = ranking.rows.find((row) => row.videoId === ranking.videoId)!;
    const peak = Math.max(1, ...ranking.rows.map((row) => row.views));
    const age = ranking.ageHours < 48 ? `${Math.max(1, ranking.ageHours)} hours` : `${Math.round(ranking.ageHours / 24)} days`;
    // Around the latest one, so it's always in view.
    const limit = size === "large" || size === "xlarge" ? 7 : 3, from = Math.max(0, Math.min(ranking.rows.length - limit, ranking.rank - 1 - Math.floor(limit / 2)));
    return <div className="hwc" data-size={size}><div className="hwc-head"><strong>{ranking.rank}<em> of {ranking.of}</em></strong><span>{compact(own.views)} in {age}</span></div>
      {size === "small" ? <p className="hwc-title">{ranking.title}</p> : <ol className="hwc-rank">{ranking.rows.slice(from, from + limit).map((row) => <li key={row.videoId} data-latest={row.videoId === ranking.videoId || undefined}><button type="button" onClick={() => open(row.videoId)} title={row.title}><span>{row.title}</span><i><i style={{ width: `${Math.max(2, (row.views / peak) * 100)}%` }} /></i><b>{row.estimated ? "~" : ""}{compact(row.views)}</b></button></li>)}</ol>}</div>;
  }}</Body></Card>;
}

type Plans = { plans: Array<{ projectId: string; name: string; plannedAt: string | null; published: boolean; timeline: Timeline }> };
function VideoSteps({ id, size, actions }: Props) {
  const channels = useChannel();
  const channel = channels.data?.channels[0];
  const plans = useReading<Plans>(channel ? `/api/youtube/channels/${channel.id}/plans` : null);
  const coming = plans.data?.plans.filter((plan) => !plan.published) || [];
  return <Card id={id} size={size} count={coming.length || undefined} onOpen={actions.channels}><Body reading={(channel ? plans : channels) as typeof plans} size={size} empty={channels.data && !channel ? NO_CHANNEL : plans.data && !coming.length ? "No videos in production" : false}>{() =>
    <ul className="hwc-videos">{coming.slice(0, size === "medium" ? 1 : 3).map((plan) => <li key={plan.projectId}><button type="button" onClick={() => actions.work({ screen: "project", projectId: plan.projectId })}><strong>{plan.name}</strong><span>{plan.plannedAt ? new Date(plan.plannedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No date"}</span></button><VideoTimeline timeline={plan.timeline} /></li>)}</ul>}</Body></Card>;
}

/* ---- Admins -------------------------------------------------------------- */

const dollars = (cents: number) => (cents / 100).toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
function SpendWidget({ id, size, actions }: Props) {
  const reading = useReading<{ months: Array<{ month: string; totalCents: number }>; monthlyRecurringCents: number }>("/api/admin/inventory/spend", 30 * 60_000);
  const months = reading.data?.months || [];
  const values = months.map((month) => month.totalCents);
  return <Card id={id} size={size} count={size !== "small" && reading.data?.monthlyRecurringCents ? `${dollars(reading.data.monthlyRecurringCents)} a month recurring` : undefined} onOpen={actions.inventory}><Body reading={reading} size={size} empty={reading.data && !values.some(Boolean) ? "Add costs in Inventory to see spend" : false}>{() =>
    <Figure size={size} value={dollars(values.at(-1) || 0)} label="this month" spark={values}><StackedArea days={months.map((month) => `${month.month}-01`)} unit="month" lines={[{ key: "spend", label: "Spend", color: "var(--cl-series-1)", values }]} format={dollars} label="Spend by month" size="small" /></Figure>}</Body></Card>;
}

function ServerWidget({ id, size, actions }: Props) {
  const reading = useReading<{ history?: PerformancePoint[]; recent?: RecentSpeed }>("/api/admin/operations/performance", 5 * 60_000);
  const points = reading.data?.history || [];
  const now = reading.data?.recent?.p95Ms;
  return <Card id={id} size={size} onOpen={actions.admin}><Body reading={reading} size={size} empty={false}>{() =>
    <Figure size={size} value={now == null ? "—" : speedLabel(now)} label="95% of requests within" spark={points.flatMap((point) => point.requestP95Ms == null ? [] : [point.requestP95Ms])}>
      {points.length > 1 ? <LineChart labels={points.map((point) => new Date(point.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))} lines={performanceLines(points)} format={speedLabel} label="Response times" size="small" legend={size === "large" || size === "xlarge"} /> : <p className="hw-empty">Builds up as the server runs</p>}
      {size !== "small" && slowestLine(reading.data?.recent) ? <small className="hw-slowest" title={slowestLine(reading.data?.recent) || undefined}>{slowestLine(reading.data?.recent)}</small> : null}
    </Figure>}</Body></Card>;
}

