-- Channels insights: reach, early views, cached per-video and channel insights.
ALTER TABLE "YouTubeChannel" ADD COLUMN "insightsJson" TEXT, ADD COLUMN "insightsAt" TIMESTAMP(3);
ALTER TABLE "YouTubeVideo"
  ADD COLUMN "impressions28d" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "ctr28d" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN "views2d" INTEGER,
  ADD COLUMN "views7d" INTEGER,
  ADD COLUMN "earlyFinal" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "insightsJson" TEXT,
  ADD COLUMN "insightsAt" TIMESTAMP(3);
