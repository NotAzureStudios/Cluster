-- Inventory asset details: warranty, photo, receipts (Library items),
-- project, kit, structured cost, and stock for consumables.
ALTER TABLE "StudioInventoryAsset"
  ADD COLUMN IF NOT EXISTS "warrantyUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "photoExt" TEXT,
  ADD COLUMN IF NOT EXISTS "receiptItemIds" TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "projectId" TEXT,
  ADD COLUMN IF NOT EXISTS "kitId" TEXT,
  ADD COLUMN IF NOT EXISTS "costCents" INTEGER,
  ADD COLUMN IF NOT EXISTS "costPeriod" TEXT NOT NULL DEFAULT 'once',
  ADD COLUMN IF NOT EXISTS "stockOnHand" INTEGER,
  ADD COLUMN IF NOT EXISTS "lowStockAt" INTEGER;
CREATE INDEX IF NOT EXISTS "StudioInventoryAsset_projectId_idx" ON "StudioInventoryAsset"("projectId");
CREATE INDEX IF NOT EXISTS "StudioInventoryAsset_kitId_idx" ON "StudioInventoryAsset"("kitId");

-- Structured cost from the free-text cost where it reads like "$89.99 / mo".
UPDATE "StudioInventoryAsset"
SET "costCents" = ROUND(CAST(substring("cost" from '([0-9]+(?:\.[0-9]{1,2})?)') AS NUMERIC) * 100)::INTEGER,
    "costPeriod" = CASE WHEN "cost" ~* '/\s*(mo|month)' THEN 'month' WHEN "cost" ~* '/\s*(yr|year|annual)' THEN 'year' ELSE 'once' END
WHERE "costCents" IS NULL AND "cost" ~ '[0-9]';

-- Equipment checkouts can have a due date; unlike a seat expiry, the item stays out until returned.
ALTER TABLE "StudioInventoryAllocation" ADD COLUMN IF NOT EXISTS "dueAt" TIMESTAMP(3);
