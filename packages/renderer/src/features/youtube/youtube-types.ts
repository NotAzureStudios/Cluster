export type Channel = { id: string; channelId: string; title: string; handle: string | null; thumbnailUrl: string | null; subscriberCount: number | null; videoCount: number | null; viewCount: number | null; status: string; lastError: string | null; lastSyncedAt: string | null; canWrite: boolean };
export type Totals = { views: number; watchHours: number; subscribers: number; avgViewSeconds: number; likes: number };
export type Video = { videoId: string; title: string; publishedAt: string | null; publishAt?: string | null; thumbnailUrl: string | null; durationSeconds: number | null; privacyStatus: string | null; views: number; likes: number; comments: number; views28d: number; watchMinutes28d: number; avgViewSeconds28d: number; avgViewPercent28d: number; subscribersGained28d: number;
  impressions28d: number; ctr28d: number; views2d: number | null; views7d: number | null; earlyFinal: boolean; outlier: number | null; projectId: string | null };
export type Analytics = { channel: Channel; days: number; lastDay: string; totals: { current: Totals; previous: Totals | null }; series: Array<{ day: string; views: number; watchMinutes: number; subscribers: number; unit: "day" | "week" | "month" }>; videos: Video[]; typicalFirstWeek: number | null; questions: number };
type Brief = { videoId: string; title: string; thumbnailUrl: string | null };
export type Live = {
  since: string | null; hours: Array<{ at: string; views: number }>; total48: number; lastHour: number; top: Array<Brief & { views: number }>; byVideo: Record<string, number[]>;
  ranking: (Brief & { ageHours: number; short: boolean; rank: number; of: number; rows: Array<Brief & { views: number; estimated: boolean }> }) | null;
};
export type Tab = "overview" | "content" | "audience" | "comments" | "planner" | "sponsors" | "revenue";

export const isShort = (video: Pick<Video, "durationSeconds">) => Boolean(video.durationSeconds && video.durationSeconds <= 180);
export const shortDate = (value: string) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
export const dateTime = (value: string) => new Date(value).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** For a datetime-local field, in this person's time zone. */
export const localInput = (value: string | null | undefined) => value ? new Date(new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "";
