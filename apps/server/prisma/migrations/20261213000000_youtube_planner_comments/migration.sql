-- Channels: what the pre-publish checklist reads, scheduled publish times, and the comments inbox.
ALTER TABLE "YouTubeVideo" ADD COLUMN "description" TEXT, ADD COLUMN "tags" TEXT, ADD COLUMN "publishAt" TIMESTAMP(3), ADD COLUMN "madeForKids" BOOLEAN, ADD COLUMN "hasCaptions" BOOLEAN;

CREATE TABLE "YouTubeComment" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorChannelId" TEXT,
    "authorAvatarUrl" TEXT,
    "text" TEXT NOT NULL,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "replyCount" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "flags" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'new',
    "doneById" TEXT,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "YouTubeComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YouTubeComment_channelId_status_publishedAt_idx" ON "YouTubeComment"("channelId", "status", "publishedAt");
CREATE INDEX "YouTubeComment_videoId_idx" ON "YouTubeComment"("videoId");
ALTER TABLE "YouTubeComment" ADD CONSTRAINT "YouTubeComment_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
