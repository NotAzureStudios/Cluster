ALTER TABLE "YouTubeChannel" ADD COLUMN "internalName" TEXT, ADD COLUMN "isMain" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "template" TEXT NOT NULL DEFAULT '{}';
-- The first channel connected starts as the main one.
UPDATE "YouTubeChannel" SET "isMain" = true WHERE "id" = (SELECT "id" FROM "YouTubeChannel" ORDER BY "createdAt", "id" LIMIT 1);
CREATE UNIQUE INDEX "YouTubeChannel_one_main" ON "YouTubeChannel"("isMain") WHERE "isMain";

ALTER TABLE "Project" ADD COLUMN "episode" INTEGER, ADD COLUMN "channelId" TEXT, ADD COLUMN "aboutProjectId" TEXT;
UPDATE "Project" SET "channelId" = "ChannelVideoPlan"."channelId" FROM "ChannelVideoPlan" WHERE "ChannelVideoPlan"."projectId" = "Project"."id";
CREATE INDEX "Project_channelId_idx" ON "Project"("channelId");
CREATE INDEX "Project_aboutProjectId_idx" ON "Project"("aboutProjectId");
ALTER TABLE "Project" ADD CONSTRAINT "Project_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_aboutProjectId_fkey" FOREIGN KEY ("aboutProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ProjectSeries" ADD COLUMN "channelId" TEXT, ADD COLUMN "playlistId" TEXT, ADD COLUMN "template" TEXT NOT NULL DEFAULT '{}', ADD COLUMN "aboutProjectId" TEXT;
-- A series whose projects are all for one channel belongs to it.
UPDATE "ProjectSeries" SET "channelId" = found."channelId" FROM (
  SELECT "seriesId", min("channelId") AS "channelId" FROM "Project" WHERE "seriesId" IS NOT NULL AND "channelId" IS NOT NULL GROUP BY "seriesId" HAVING count(DISTINCT "channelId") = 1
) found WHERE found."seriesId" = "ProjectSeries"."id";
ALTER TABLE "ProjectSeries" ADD CONSTRAINT "ProjectSeries_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ProjectSeries" ADD CONSTRAINT "ProjectSeries_aboutProjectId_fkey" FOREIGN KEY ("aboutProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ChannelVideoPlan" DROP COLUMN "channelId", ADD COLUMN "options" TEXT NOT NULL DEFAULT '{}';
CREATE INDEX "ChannelVideoPlan_plannedAt_idx" ON "ChannelVideoPlan"("plannedAt");
ALTER TABLE "YouTubeVideo" ADD COLUMN "firstComment" TEXT, ADD COLUMN "captionsJson" TEXT;

CREATE TABLE "YouTubePlaylist" (
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "privacyStatus" TEXT NOT NULL DEFAULT 'public',
  "thumbnailUrl" TEXT,
  "itemCount" INTEGER NOT NULL DEFAULT 0,
  "publishedAt" TIMESTAMP(3),
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "YouTubePlaylist_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YouTubePlaylist_channelId_idx" ON "YouTubePlaylist"("channelId");
ALTER TABLE "YouTubePlaylist" ADD CONSTRAINT "YouTubePlaylist_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouTubePlaylistItem" (
  "id" TEXT NOT NULL,
  "playlistId" TEXT NOT NULL,
  "videoId" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "title" TEXT NOT NULL DEFAULT '',
  "thumbnailUrl" TEXT,
  CONSTRAINT "YouTubePlaylistItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YouTubePlaylistItem_playlistId_position_idx" ON "YouTubePlaylistItem"("playlistId", "position");
CREATE INDEX "YouTubePlaylistItem_videoId_idx" ON "YouTubePlaylistItem"("videoId");
ALTER TABLE "YouTubePlaylistItem" ADD CONSTRAINT "YouTubePlaylistItem_playlistId_fkey" FOREIGN KEY ("playlistId") REFERENCES "YouTubePlaylist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChannelLinkBlock" (
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChannelLinkBlock_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChannelLinkBlock_channelId_name_key" ON "ChannelLinkBlock"("channelId", "name");
ALTER TABLE "ChannelLinkBlock" ADD CONSTRAINT "ChannelLinkBlock_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChannelIdea" (
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "source" TEXT NOT NULL DEFAULT 'manual',
  "sourceId" TEXT,
  "sourceText" TEXT,
  "sourceBy" TEXT,
  "projectId" TEXT,
  "archivedAt" TIMESTAMP(3),
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChannelIdea_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChannelIdea_channelId_archivedAt_createdAt_idx" ON "ChannelIdea"("channelId", "archivedAt", "createdAt");
ALTER TABLE "ChannelIdea" ADD CONSTRAINT "ChannelIdea_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouTubeKeyword" (
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "term" TEXT NOT NULL,
  "tracked" BOOLEAN NOT NULL DEFAULT false,
  "resultJson" TEXT,
  "checkedAt" TIMESTAMP(3),
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "YouTubeKeyword_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "YouTubeKeyword_channelId_term_key" ON "YouTubeKeyword"("channelId", "term");
ALTER TABLE "YouTubeKeyword" ADD CONSTRAINT "YouTubeKeyword_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouTubeKeywordRank" (
  "keywordId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "rank" INTEGER,
  CONSTRAINT "YouTubeKeywordRank_pkey" PRIMARY KEY ("keywordId", "day")
);
ALTER TABLE "YouTubeKeywordRank" ADD CONSTRAINT "YouTubeKeywordRank_keywordId_fkey" FOREIGN KEY ("keywordId") REFERENCES "YouTubeKeyword"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouTubeBulkEdit" (
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "items" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "undoOfId" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "YouTubeBulkEdit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YouTubeBulkEdit_channelId_createdAt_idx" ON "YouTubeBulkEdit"("channelId", "createdAt");
ALTER TABLE "YouTubeBulkEdit" ADD CONSTRAINT "YouTubeBulkEdit_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
