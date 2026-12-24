import type { ReactNode } from "react";
import { compact, Delta, Headline } from "../../components/ClusterCharts";
import type { Live } from "../youtube/youtube-types";
import { hoursLabel, trendPath, useReading, type HoursTrend, type WorkTrend } from "./trend-data";

/** The last week in a sentence, from whatever this person can see. Nothing to say, nothing shown. */
export function HomeHeadline({ projects, time, channels, onProjects, onTime, onChannels }: { projects: boolean; time: boolean; channels: boolean; onProjects: () => void; onTime: () => void; onChannels: () => void }) {
  const work = useReading<WorkTrend>(projects ? trendPath("work", { days: "7" }) : null).data;
  const hours = useReading<HoursTrend>(time ? trendPath("hours", { days: "7", scope: "me" }) : null).data;
  const channel = useReading<{ channels: Array<{ id: string }> }>(channels ? "/api/youtube/overview" : null).data?.channels[0];
  const live = useReading<Live>(channel ? `/api/youtube/channels/${channel.id}/live` : null, 10 * 60_000).data;
  const parts: ReactNode[] = [];
  if (work?.total) parts.push(<><button type="button" onClick={onProjects}>{compact(work.total)} {work.total === 1 ? "task" : "tasks"}</button> finished <Delta now={work.total} before={work.previous} /></>);
  if (hours?.total) parts.push(<>you logged <button type="button" onClick={onTime}>{hoursLabel(hours.total)}</button></>);
  if (live?.total48) parts.push(<>the channel had <button type="button" onClick={onChannels}>{compact(live.total48)} views</button> in 48 hours</>);
  if (!parts.length) return null;
  return <div className="home-headline"><Headline parts={[<>In the last week, {parts[0]}</>, ...parts.slice(1)]} /></div>;
}
