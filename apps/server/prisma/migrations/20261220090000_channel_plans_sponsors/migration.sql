-- Video projects on a channel, Shorts cut from them, title/thumbnail swaps, comments made into cards, and sponsors.
CREATE TABLE "ChannelVideoPlan" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "plannedAt" TIMESTAMP(3),
    "checklist" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChannelVideoPlan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChannelVideoPlan_projectId_key" ON "ChannelVideoPlan"("projectId");
CREATE INDEX "ChannelVideoPlan_channelId_plannedAt_idx" ON "ChannelVideoPlan"("channelId", "plannedAt");
ALTER TABLE "ChannelVideoPlan" ADD CONSTRAINT "ChannelVideoPlan_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChannelVideoPlan" ADD CONSTRAINT "ChannelVideoPlan_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "YouTubeChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChannelClip" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "startSeconds" INTEGER NOT NULL DEFAULT 0,
    "endSeconds" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "videoId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChannelClip_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChannelClip_planId_position_idx" ON "ChannelClip"("planId", "position");
ALTER TABLE "ChannelClip" ADD CONSTRAINT "ChannelClip_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ChannelVideoPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouTubeVariant" (
    "id" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "imageUrl" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "statsJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "YouTubeVariant_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YouTubeVariant_videoId_kind_startedAt_idx" ON "YouTubeVariant"("videoId", "kind", "startedAt");

ALTER TABLE "YouTubeComment" ADD COLUMN "cardId" TEXT;

CREATE TABLE "Sponsor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "website" TEXT,
    "notes" TEXT,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Sponsor_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Sponsor_archived_name_idx" ON "Sponsor"("archived", "name");

CREATE TABLE "SponsorContact" (
    "id" TEXT NOT NULL,
    "sponsorId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SponsorContact_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SponsorContact_sponsorId_userId_key" ON "SponsorContact"("sponsorId", "userId");
CREATE INDEX "SponsorContact_userId_idx" ON "SponsorContact"("userId");
ALTER TABLE "SponsorContact" ADD CONSTRAINT "SponsorContact_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SponsorContact" ADD CONSTRAINT "SponsorContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SponsorDeal" (
    "id" TEXT NOT NULL,
    "sponsorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'negotiating',
    "valueCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SponsorDeal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SponsorDeal_sponsorId_status_idx" ON "SponsorDeal"("sponsorId", "status");
ALTER TABLE "SponsorDeal" ADD CONSTRAINT "SponsorDeal_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SponsorDeliverable" (
    "id" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'integration',
    "title" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'planned',
    "projectId" TEXT,
    "videoId" TEXT,
    "draftUrl" TEXT,
    "draftNote" TEXT,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SponsorDeliverable_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SponsorDeliverable_dealId_position_idx" ON "SponsorDeliverable"("dealId", "position");
CREATE INDEX "SponsorDeliverable_projectId_idx" ON "SponsorDeliverable"("projectId");
ALTER TABLE "SponsorDeliverable" ADD CONSTRAINT "SponsorDeliverable_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "SponsorDeal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SponsorInvoice" (
    "id" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "number" TEXT,
    "amountCents" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SponsorInvoice_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SponsorInvoice_dealId_idx" ON "SponsorInvoice"("dealId");
ALTER TABLE "SponsorInvoice" ADD CONSTRAINT "SponsorInvoice_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "SponsorDeal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
