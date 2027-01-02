/** Opening one video's page in Channels from elsewhere (an Inbox alert). */
export const CHANNEL_VIDEO_OPEN_EVENT = "cluster:channel-video-open";
let pending: string | null = null, pendingChannel: string | null = null;

export function openChannelVideo(videoId: string) {
  pending = videoId;
  window.dispatchEvent(new CustomEvent(CHANNEL_VIDEO_OPEN_EVENT));
}

export function openChannel(channelId: string) {
  pendingChannel = channelId;
  window.dispatchEvent(new CustomEvent(CHANNEL_VIDEO_OPEN_EVENT));
}

export function takePendingChannel() {
  const channelId = pendingChannel;
  pendingChannel = null;
  return channelId;
}

export function takePendingChannelVideo() {
  const videoId = pending;
  pending = null;
  return videoId;
}

/** Which video is asked for, leaving it for the channel's page to take. */
export const peekPendingChannelVideo = () => pending;
