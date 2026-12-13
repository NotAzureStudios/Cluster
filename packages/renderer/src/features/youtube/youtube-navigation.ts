/** Opening one video's page in Channels from elsewhere (an Inbox alert). */
export const CHANNEL_VIDEO_OPEN_EVENT = "cluster:channel-video-open";
let pending: string | null = null;

export function openChannelVideo(videoId: string) {
  pending = videoId;
  window.dispatchEvent(new CustomEvent(CHANNEL_VIDEO_OPEN_EVENT));
}

export function takePendingChannelVideo() {
  const videoId = pending;
  pending = null;
  return videoId;
}
