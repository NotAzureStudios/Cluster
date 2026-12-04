-- YouTube channels connected with the studio's OAuth client, their videos and daily analytics.
CREATE TABLE "YouTubeChannel" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT,
    "thumbnailUrl" TEXT,
    "subscriberCount" INTEGER,
    "videoCount" INTEGER,
    "viewCount" BIGINT,
    "uploadsPlaylistId" TEXT,
    "encryptedRefreshToken" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lastError" TEXT,
    "connectedById" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "YouTubeChannel_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "YouTubeChannel_channelId_key" ON "YouTubeChannel"("channelId");

CREATE TABLE "YouTubeVideo" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "thumbnailUrl" TEXT,
    "durationSeconds" INTEGER,
    "privacyStatus" TEXT,
    "views" BIGINT NOT NULL DEFAULT 0,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "comments" INTEGER NOT NULL DEFAULT 0,
    "views28d" INTEGER NOT NULL DEFAULT 0,
    "watchMinutes28d" INTEGER NOT NULL DEFAULT 0,
    "avgViewSeconds28d" INTEGER NOT NULL DEFAULT 0,
    "avgViewPercent28d" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "subscribersGained28d" INTEGER NOT NULL DEFAULT 0,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "YouTubeVideo_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "YouTubeVideo_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "YouTubeVideo_videoId_key" ON "YouTubeVideo"("videoId");
CREATE INDEX "YouTubeVideo_channelId_publishedAt_idx" ON "YouTubeVideo"("channelId", "publishedAt");
CREATE INDEX "YouTubeVideo_projectId_idx" ON "YouTubeVideo"("projectId");

CREATE TABLE "YouTubeChannelDay" (
    "channelId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "watchMinutes" INTEGER NOT NULL DEFAULT 0,
    "avgViewSeconds" INTEGER NOT NULL DEFAULT 0,
    "subscribersGained" INTEGER NOT NULL DEFAULT 0,
    "subscribersLost" INTEGER NOT NULL DEFAULT 0,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "comments" INTEGER NOT NULL DEFAULT 0,
    "shares" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "YouTubeChannelDay_pkey" PRIMARY KEY ("channelId", "day"),
    CONSTRAINT "YouTubeChannelDay_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
