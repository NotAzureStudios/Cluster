import { plainErrorText } from "../../core/plain-error";

/* Google's errors can carry a link to fix them (turning an API on). It shows as a link,
   not as a long address in the message. */
const FIX = /Turn it on \((https:\/\/console\.cloud\.google\.com\/[^\s)]+)\)/;

export function YouTubeErrorText({ text }: { text: string }) {
  const match = FIX.exec(text);
  if (!match) return <>{plainErrorText(text)}</>;
  return <>{text.slice(0, match.index)}<a href={match[1]} target="_blank" rel="noreferrer">Turn it on</a>{text.slice(match.index + match[0].length)}</>;
}

/** The Google Cloud project an OAuth client belongs to: its client ID starts with the project number. */
export function googleProjectNumber(clientId: string) {
  return /^(\d{6,})-/.exec(clientId.trim())?.[1] || null;
}

export const YOUTUBE_APIS = [
  { service: "youtube.googleapis.com", label: "YouTube Data API v3" },
  { service: "youtubeanalytics.googleapis.com", label: "YouTube Analytics API" },
];

export const enableApiUrl = (service: string, project: string | null) =>
  `https://console.cloud.google.com/apis/library/${service}${project ? `?project=${project}` : ""}`;
