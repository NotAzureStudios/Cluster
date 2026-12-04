-- Seat usage: when the holder last confirmed or used a digital seat, and when
-- Cluster last asked them whether they still need it.
ALTER TABLE "StudioInventoryAllocation" ADD COLUMN "lastUsedAt" TIMESTAMP(3);
ALTER TABLE "StudioInventoryAllocation" ADD COLUMN "idleNoticeAt" TIMESTAMP(3);
CREATE INDEX "StudioInventoryAllocation_status_lastUsedAt_idx" ON "StudioInventoryAllocation"("status", "lastUsedAt");
