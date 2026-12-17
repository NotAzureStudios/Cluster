-- Library: an item's status is the one record of its lifecycle and of whether it is in Trash.
-- "lifecycleState" repeated part of the status list and could disagree with it. "deletedAt" and
-- "deletedById" stay as when and by whom an item was moved to Trash; they no longer decide it.

-- Keep a review state that was only recorded in "lifecycleState".
UPDATE "LibraryItem" SET "status" = "lifecycleState"
WHERE "status" = 'active' AND "lifecycleState" IN ('in-review', 'approved', 'deprecated');

-- Status is what the Library shows, so it wins where the two disagree about Trash.
UPDATE "LibraryItem" SET "deletedAt" = NULL, "deletedById" = NULL
WHERE "status" <> 'trashed' AND ("deletedAt" IS NOT NULL OR "deletedById" IS NOT NULL);
UPDATE "LibraryItem" SET "deletedAt" = "updatedAt"
WHERE "status" = 'trashed' AND "deletedAt" IS NULL;

-- Open hierarchy Trash and Archive records restore to the same folded status.
UPDATE "LibraryHierarchyLifecycleEntry" SET "priorStatus" = "priorLifecycleState"
WHERE "priorStatus" = 'active' AND "priorLifecycleState" IN ('in-review', 'approved', 'deprecated');

UPDATE "LibraryVersion" SET "status" = "lifecycleState"
WHERE "status" = 'active' AND "lifecycleState" IN ('in-review', 'approved', 'deprecated');

-- Saved Library queries that filtered, sorted or grouped on the old field now use status.
UPDATE "LibraryCollection"
SET "queryJson" = regexp_replace("queryJson", '"lifecycleState"', '"status"', 'g')
WHERE "queryJson" LIKE '%"lifecycleState"%';
UPDATE "SavedDataView"
SET "query" = regexp_replace("query"::text, '"lifecycleState"', '"status"', 'g')::jsonb,
    "layout" = regexp_replace("layout"::text, '"lifecycleState"', '"status"', 'g')::jsonb
WHERE ("resourceKind" = 'library' OR "scope" LIKE 'library%') AND ("query"::text LIKE '%"lifecycleState"%' OR "layout"::text LIKE '%"lifecycleState"%');

DROP INDEX IF EXISTS "LibraryItem_lifecycleState_updatedAt_idx";
ALTER TABLE "LibraryItem" DROP COLUMN "lifecycleState";
ALTER TABLE "LibraryVersion" DROP COLUMN "lifecycleState";
ALTER TABLE "LibraryHierarchyLifecycleEntry" DROP COLUMN "priorLifecycleState";
