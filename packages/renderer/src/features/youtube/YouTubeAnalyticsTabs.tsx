import { compact } from "./YouTubeInsights";
import { sourceColor } from "./YouTubeCharts";

type Row = Record<string, string | number | null>;
export type ChannelReport = {
  days: number; since: string; until: string; fetchedAt: string;
  totals: Row | null; previous: Row | null; cards: Row | null;
  contentType: Row[]; demographics: Row[]; countries: Row[]; devices: Row[]; os: Row[]; playback: Row[]; subscribed: Row[]; sharing: Row[];
  traffic: Row[]; search: Row[]; external: Row[]; playlists: Row[]; suggested: Row[];
  trafficDaily?: { unit: "day" | "week" | "month"; days: string[]; sources: Array<{ source: string; views: number[] }> };
  revenue: { totals: Row; daily: Row[]; videos: Row[] } | null;
};

const num = (value: unknown) => Number(value) || 0;
const percent = (value: number) => `${value >= 10 ? Math.round(value) : value.toFixed(1)}%`;
const money = (value: number) => Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 0 : 2 }).format(value);
export const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
const humanize = (code: string) => { const text = code.toLowerCase().replace(/_/g, " "); return text.charAt(0).toUpperCase() + text.slice(1); };
const named = (names: Record<string, string>) => (code: unknown) => names[String(code)] || humanize(String(code));

export const SOURCE = named({
  YT_SEARCH: "YouTube search", RELATED_VIDEO: "Suggested videos", SUBSCRIBER: "Browse features", EXT_URL: "External",
  NO_LINK_OTHER: "Direct or unknown", NO_LINK_EMBEDDED: "Embedded", NOTIFICATION: "Notifications", PLAYLIST: "Playlists",
  YT_PLAYLIST_PAGE: "Playlist pages", YT_CHANNEL: "Channel pages", YT_OTHER_PAGE: "Other YouTube pages", END_SCREEN: "End screens",
  ANNOTATION: "Cards", CAMPAIGN_CARD: "Campaign cards", SHORTS: "Shorts feed", HASHTAGS: "Hashtag pages", SOUND_PAGE: "Sound pages",
  ADVERTISING: "Ads", PROMOTED: "Promoted", LIVE_REDIRECT: "Live redirects", IMMERSIVE_LIVE: "Live feed", SHORTS_CONTENT_LINKS: "Shorts links",
  RELATED_VIDEO_SHORTS: "Suggested Shorts", VIDEO_REMIXES: "Remixes",
});
const DEVICE = named({ DESKTOP: "Computer", MOBILE: "Phone", TABLET: "Tablet", TV: "TV", GAME_CONSOLE: "Game console", UNKNOWN_PLATFORM: "Other" });
const OS = named({ IOS: "iOS", MACINTOSH: "macOS", ANDROID: "Android", WINDOWS: "Windows", LINUX: "Linux", CHROMECAST: "Chromecast", PLAYSTATION: "PlayStation", XBOX: "Xbox", SMART_TV: "Smart TV", WEBOS: "webOS", TIZEN: "Tizen", ROKU: "Roku", FIRE_OS: "Fire OS" });
const PLAYBACK = named({ WATCH: "Watch page", EMBEDDED: "Embedded on sites", CHANNEL: "Channel page", BROWSE: "Home and browse", SEARCH: "Search results", YT_OTHER: "Other YouTube pages", SHORTS: "Shorts feed", EXTERNAL_APP: "Other apps", MOBILE: "Mobile" });
const SHARING = named({ WHATS_APP: "WhatsApp", COPY_PASTE: "Copied link", TWITTER: "X", FACEBOOK: "Facebook", REDDIT: "Reddit", DISCORD: "Discord", EMAIL: "Email", TEXT_MESSAGE: "Messages", GMAIL: "Gmail", TELEGRAM: "Telegram", LINKEDIN: "LinkedIn", INSTAGRAM: "Instagram", OTHER: "Other" });
const CONTENT: Record<string, string> = { shorts: "Shorts", videoondemand: "Videos", livestream: "Live", story: "Stories", unspecified: "Other" };
const contentName = (code: unknown) => CONTENT[String(code).toLowerCase().replace(/_/g, "").replace(/^creatorcontenttype/, "")] || humanize(String(code));
const GENDER: Record<string, string> = { female: "Female", male: "Male", user_specified: "Other" };
const ageName = (code: unknown) => String(code).replace(/^age/, "").replace(/-$/, "+").replace("-", "–");
let regions: Intl.DisplayNames | null = null;
const country = (code: unknown) => { try { regions ||= new Intl.DisplayNames(undefined, { type: "region" }); return regions.of(String(code)) || String(code); } catch { return String(code); } };

/** Horizontal bars as shares of the total; hover shows the count. */
export function Bars({ rows, limit = 8, unit = "views" }: { rows: Array<{ label: string; value: number; color?: string }>; limit?: number; unit?: string }) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  if (!total) return <p className="muted">No data yet.</p>;
  return <ul className="yt__bars">
    {rows.slice(0, limit).map((row) => <li key={row.label} title={`${compact(row.value)} ${unit}`}>
      <span>{row.label}</span>
      <i style={{ width: `${Math.max(2, (row.value / total) * 100)}%`, ...(row.color ? { background: row.color } : {}) }} />
      <b>{percent((row.value / total) * 100)}</b>
    </li>)}
  </ul>;
}

/** One bar split into parts, with a legend underneath. */
function Split({ parts }: { parts: Array<{ label: string; value: number }> }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (!total) return <p className="muted">No data yet.</p>;
  return <div className="yt__splitbar">
    <div>{parts.map((part, index) => <i key={part.label} data-part={index} style={{ width: `${(part.value / total) * 100}%` }} title={`${part.label}: ${compact(part.value)}`} />)}</div>
    <ul>{parts.map((part, index) => <li key={part.label} data-part={index}><span>{part.label}</span><b>{percent((part.value / total) * 100)}</b></li>)}</ul>
  </div>;
}

/** Columns over time. Long ranges arrive as weeks or months. */
export function Columns({ rows, format = compact, unit = "day" }: { rows: Array<{ day: string; value: number }>; format?: (value: number) => string; unit?: "day" | "week" | "month" }) {
  if (!rows.length) return <p className="muted">No analytics yet. YouTube reports with a two-day delay.</p>;
  const peak = Math.max(1, ...rows.map((row) => row.value));
  const label = (day: string) => {
    const date = new Date(`${day}T12:00:00`);
    return unit === "month" ? date.toLocaleDateString(undefined, { month: "short", year: "numeric" })
      : `${unit === "week" ? "Week of " : ""}${date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: rows.length > 60 ? "numeric" : undefined })}`;
  };
  return <div className="yt__chart" role="img" aria-label={`Per ${unit}`}>
    {rows.map((row) => <span key={row.day} title={`${label(row.day)}: ${format(row.value)}`}><i style={{ height: `${Math.max(1, Math.round((Math.max(0, row.value) / peak) * 100))}%` }} /></span>)}
  </div>;
}

/** A number with its change against the range before. */
export function Tile({ label, value, current, previous, note }: { label: string; value: string; current?: number; previous?: number | null; note?: string }) {
  const delta = previous ? Math.round(((num(current) - previous) / Math.abs(previous)) * 100) : null;
  return <div className="yt__tile"><small>{label}</small><b>{value}</b>
    {previous === undefined ? note ? <span>{note}</span> : null : delta == null ? <span>—</span> : <span data-tone={delta > 0 ? "up" : delta < 0 ? "down" : "flat"}>{delta > 0 ? "▲" : delta < 0 ? "▼" : ""} {Math.abs(delta)}%</span>}
  </div>;
}

function Panel({ title, note, children, wide }: { title: string; note?: string; children: React.ReactNode; wide?: boolean }) {
  return <section className={`yt__panel${wide ? " yt__panel--wide" : ""}`}><header><strong>{title}</strong>{note ? <small>{note}</small> : null}</header>{children}</section>;
}

function Ranked({ rows, label, value = (row: Row) => compact(num(row.views)), empty = "None yet." }: { rows: Row[]; label: (row: Row) => React.ReactNode; value?: (row: Row) => string; empty?: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return <ol className="yt__terms">{rows.map((row, index) => <li key={index}><span>{label(row)}</span><b>{value(row)}</b></li>)}</ol>;
}

const watchLink = (id: unknown, title: unknown) => <a href={`https://www.youtube.com/watch?v=${String(id)}`} target="_blank" rel="noreferrer">{String(title || id)}</a>;

/** Where views come from: sources, searches, sites, suggesting videos and playlists. */
export function DiscoveryPanels({ report }: { report: ChannelReport }) {
  return <div className="yt__grid">
    <Panel title="Traffic sources"><Bars rows={report.traffic.map((row) => ({ label: SOURCE(row.source), value: num(row.views), color: sourceColor(row.source) }))} /></Panel>
    <Panel title="YouTube searches"><Ranked rows={report.search.slice(0, 10)} label={(row) => String(row.term)} empty="No search views yet." /></Panel>
    <Panel title="Suggested next to"><Ranked rows={report.suggested} label={(row) => watchLink(row.insightTrafficSourceDetail, row.title)} empty="Not suggested yet." /></Panel>
    <Panel title="Other sites"><Ranked rows={report.external} label={(row) => String(row.insightTrafficSourceDetail)} empty="No outside traffic yet." /></Panel>
    {report.playlists.length ? <Panel title="Playlists"><Ranked rows={report.playlists} label={(row) => String(row.insightTrafficSourceDetail)} /></Panel> : null}
  </div>;
}

/** Engagement, formats and cards. */
export function ContentPanels({ report }: { report: ChannelReport }) {
  const now = report.totals || {}, before = report.previous;
  const compare = (key: string) => before ? num(before[key]) : undefined;
  const likes = num(now.likes), dislikes = num(now.dislikes);
  const playlistNet = num(now.videosAddedToPlaylists) - num(now.videosRemovedFromPlaylists);
  const formats = report.contentType.filter((row) => num(row.views) > 0);
  const totalViews = formats.reduce((sum, row) => sum + num(row.views), 0) || 1;
  const cards = report.cards;
  return <>
    <div className="yt__tiles yt__tiles--six">
      <Tile label="Likes" value={compact(likes)} current={likes} previous={compare("likes")} />
      <Tile label="Comments" value={compact(num(now.comments))} current={num(now.comments)} previous={compare("comments")} />
      <Tile label="Shares" value={compact(num(now.shares))} current={num(now.shares)} previous={compare("shares")} />
      <Tile label="Saved to playlists" value={`${playlistNet >= 0 ? "+" : ""}${compact(playlistNet)}`} current={playlistNet} previous={before ? num(before.videosAddedToPlaylists) - num(before.videosRemovedFromPlaylists) : undefined} />
      <Tile label="Avg viewed" value={percent(num(now.averageViewPercentage))} current={num(now.averageViewPercentage)} previous={compare("averageViewPercentage")} />
      <Tile label="Like ratio" value={likes + dislikes ? percent((likes / (likes + dislikes)) * 100) : "—"} />
    </div>
    <div className="yt__grid">
      <Panel title="Formats">
        {formats.length ? <div className="yt__formats">{formats.map((row) => <div key={String(row.creatorContentType)} className="yt__stat">
          <small>{contentName(row.creatorContentType)}</small><b>{percent((num(row.views) / totalViews) * 100)}</b>
          <span title={`${compact(num(row.views))} views · ${duration(num(row.averageViewDuration))} average · ${compact(num(row.subscribersGained))} subscribers`}>{compact(num(row.views))} · {duration(num(row.averageViewDuration))} avg</span>
        </div>)}</div> : <p className="muted">No data yet.</p>}
      </Panel>
      <Panel title="Cards">
        {cards && num(cards.cardTeaserImpressions) ? <div className="yt__formats">
          <div className="yt__stat"><small>Teasers shown</small><b>{compact(num(cards.cardTeaserImpressions))}</b><span>{percent(num(cards.cardTeaserClickRate) * 100)} clicked</span></div>
          <div className="yt__stat"><small>Cards opened</small><b>{compact(num(cards.cardImpressions))}</b><span>{percent(num(cards.cardClickRate) * 100)} clicked</span></div>
          <div className="yt__stat"><small>Card clicks</small><b>{compact(num(cards.cardClicks) + num(cards.cardTeaserClicks))}</b></div>
        </div> : <p className="muted">No cards shown in this range.</p>}
      </Panel>
    </div>
  </>;
}

/** Who watches: subscribers, age and gender, places, devices, where they watch, how they share. */
export function AudiencePanels({ report }: { report: Pick<ChannelReport, "demographics" | "countries" | "devices" | "os" | "playback" | "subscribed" | "sharing"> }) {
  const subscribed = (status: string) => num(report.subscribed.find((row) => row.subscribedStatus === status)?.views);
  const ages = new Map<string, number>(), genders = new Map<string, number>();
  for (const row of report.demographics) {
    ages.set(ageName(row.ageGroup), (ages.get(ageName(row.ageGroup)) || 0) + num(row.viewerPercentage));
    const gender = GENDER[String(row.gender)] || humanize(String(row.gender));
    genders.set(gender, (genders.get(gender) || 0) + num(row.viewerPercentage));
  }
  return <div className="yt__grid">
    <Panel title="Subscribers vs not"><Split parts={[{ label: "Subscribed", value: subscribed("SUBSCRIBED") }, { label: "Not subscribed", value: subscribed("UNSUBSCRIBED") }]} /></Panel>
    <Panel title="Gender"><Split parts={[...genders].map(([label, value]) => ({ label, value }))} /></Panel>
    <Panel title="Age"><Bars rows={[...ages].sort(([a], [b]) => a.localeCompare(b)).map(([label, value]) => ({ label, value }))} unit="% of viewers" /></Panel>
    <Panel title="Countries"><Bars rows={report.countries.map((row) => ({ label: country(row.country), value: num(row.views) }))} limit={10} /></Panel>
    <Panel title="Devices"><Bars rows={report.devices.map((row) => ({ label: DEVICE(row.deviceType), value: num(row.views) }))} /></Panel>
    <Panel title="Operating systems"><Bars rows={report.os.map((row) => ({ label: OS(row.operatingSystem), value: num(row.views) }))} /></Panel>
    <Panel title="Where they watch"><Bars rows={report.playback.map((row) => ({ label: PLAYBACK(row.insightPlaybackLocationType), value: num(row.views) }))} /></Panel>
    <Panel title="Shared to"><Bars rows={report.sharing.map((row) => ({ label: SHARING(row.sharingService), value: num(row.shares) }))} unit="shares" /></Panel>
  </div>;
}

/** Earnings for monetized channels. Managers only. */
export function RevenuePanels({ report }: { report: ChannelReport }) {
  const revenue = report.revenue!;
  const totals = revenue.totals, views = num(report.totals?.views);
  const long = revenue.daily.length > 90;
  const series = long ? bucketByMonth(revenue.daily) : revenue.daily.map((row) => ({ day: String(row.day), value: num(row.estimatedRevenue) }));
  return <>
    <div className="yt__tiles yt__tiles--six">
      <Tile label="Revenue" value={money(num(totals.estimatedRevenue))} />
      <Tile label="RPM" value={views ? money((num(totals.estimatedRevenue) / views) * 1000) : "—"} />
      <Tile label="Playback CPM" value={money(num(totals.playbackBasedCpm))} />
      <Tile label="Ad revenue" value={money(num(totals.estimatedAdRevenue))} />
      <Tile label="Premium" value={money(num(totals.estimatedRedPartnerRevenue))} />
      <Tile label="Monetized playbacks" value={compact(num(totals.monetizedPlaybacks))} />
    </div>
    <Panel title="Revenue" note={long ? "By month" : "By day"}><Columns rows={series} format={money} unit={long ? "month" : "day"} /></Panel>
    <Panel title="Top earners"><Ranked rows={revenue.videos} label={(row) => watchLink(row.video, row.title)} value={(row) => money(num(row.estimatedRevenue))} /></Panel>
  </>;
}

function bucketByMonth(rows: Row[]) {
  const months = new Map<string, number>();
  for (const row of rows) { const key = `${String(row.day).slice(0, 7)}-01`; months.set(key, (months.get(key) || 0) + num(row.estimatedRevenue)); }
  return [...months].map(([day, value]) => ({ day, value }));
}
