-- YouTube editing, hourly view counts, Library uploads to YouTube and production steps.
ALTER TABLE "YouTubeChannel" ADD COLUMN "canWrite" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "YouTubeComment" ADD COLUMN "hiddenAt" TIMESTAMP(3);
ALTER TABLE "ChannelVideoPlan" ADD COLUMN "steps" TEXT NOT NULL DEFAULT '{}';

CREATE TABLE "YouTubeViewSample" (
    "videoId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "views" BIGINT NOT NULL,
    CONSTRAINT "YouTubeViewSample_pkey" PRIMARY KEY ("videoId", "at")
);
CREATE INDEX "YouTubeViewSample_channelId_at_idx" ON "YouTubeViewSample"("channelId", "at");
ALTER TABLE "YouTubeViewSample" ADD CONSTRAINT "YouTubeViewSample_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouTubeUpload" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "libraryItemId" TEXT NOT NULL,
    "projectId" TEXT,
    "detailsJson" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "sentBytes" BIGINT NOT NULL DEFAULT 0,
    "totalBytes" BIGINT NOT NULL DEFAULT 0,
    "encryptedSession" TEXT,
    "videoId" TEXT,
    "error" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "YouTubeUpload_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YouTubeUpload_channelId_createdAt_idx" ON "YouTubeUpload"("channelId", "createdAt");
ALTER TABLE "YouTubeUpload" ADD CONSTRAINT "YouTubeUpload_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
