import { OTHER_COLOR, type Line } from "../../components/ClusterCharts";

/** A traffic source keeps its color wherever it appears; the rest are part of "Other". */
const SOURCE_SLOT: Record<string, number> = { SUBSCRIBER: 1, RELATED_VIDEO: 2, YT_SEARCH: 3, EXT_URL: 4, SHORTS: 5, NO_LINK_OTHER: 6, YT_CHANNEL: 7, NOTIFICATION: 8 };
export const sourceColor = (source: unknown) => SOURCE_SLOT[String(source)] ? `var(--cl-series-${SOURCE_SLOT[String(source)]})` : OTHER_COLOR;

export const humanize = (code: string) => { const text = code.toLowerCase().replace(/_/g, " "); return text.charAt(0).toUpperCase() + text.slice(1); };
export const named = (names: Record<string, string>) => (code: unknown) => names[String(code)] || humanize(String(code));

export const SOURCE = named({
  YT_SEARCH: "YouTube search", RELATED_VIDEO: "Suggested videos", SUBSCRIBER: "Browse features", EXT_URL: "External",
  NO_LINK_OTHER: "Direct or unknown", NO_LINK_EMBEDDED: "Embedded", NOTIFICATION: "Notifications", PLAYLIST: "Playlists",
  YT_PLAYLIST_PAGE: "Playlist pages", YT_CHANNEL: "Channel pages", YT_OTHER_PAGE: "Other YouTube pages", END_SCREEN: "End screens",
  ANNOTATION: "Cards", CAMPAIGN_CARD: "Campaign cards", SHORTS: "Shorts feed", HASHTAGS: "Hashtag pages", SOUND_PAGE: "Sound pages",
  ADVERTISING: "Ads", PROMOTED: "Promoted", LIVE_REDIRECT: "Live redirects", IMMERSIVE_LIVE: "Live feed", SHORTS_CONTENT_LINKS: "Shorts links",
  RELATED_VIDEO_SHORTS: "Suggested Shorts", VIDEO_REMIXES: "Remixes",
});

type Split = { unit: "day" | "week" | "month"; days: string[]; sources: Array<{ source: string; views: number[] }> };
/** Views by source, ready to stack. Sources without a color of their own are drawn as one "Other". */
export function channelTrafficLines(split: Split | null | undefined): { days: string[]; unit: Split["unit"]; lines: Line[] } | null {
  if (!split?.sources.length) return null;
  const other = new Array<number>(split.days.length).fill(0);
  const own = split.sources.flatMap((entry) => {
    const color = sourceColor(entry.source);
    if (color !== OTHER_COLOR) return [{ key: entry.source, label: SOURCE(entry.source), color, values: entry.views }];
    entry.views.forEach((value, index) => { other[index] += value; });
    return [];
  }).sort((a, b) => a.color.localeCompare(b.color));
  return { days: split.days, unit: split.unit, lines: [...own, ...(other.some(Boolean) ? [{ key: "OTHER", label: "Other", color: OTHER_COLOR, values: other }] : [])] };
}
