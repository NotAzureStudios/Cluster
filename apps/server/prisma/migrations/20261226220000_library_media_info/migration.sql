-- Library media info: when, where and with what a picture or video was taken, and its automatic tags.
CREATE TABLE "LibraryMediaInfo" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "sourceChecksumSha256" TEXT NOT NULL,
    "infoVersion" INTEGER NOT NULL,
    "takenAt" TIMESTAMP(3),
    "takenMinute" INTEGER,
    "takenSource" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "place" TEXT,
    "placeSearch" TEXT NOT NULL DEFAULT '',
    "camera" TEXT,
    "lens" TEXT,
    "exposure" TEXT,
    "autoTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hiddenTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tagsVersion" INTEGER NOT NULL DEFAULT 0,
    "indexError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LibraryMediaInfo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LibraryMediaInfo_itemId_key" ON "LibraryMediaInfo"("itemId");
CREATE INDEX "LibraryMediaInfo_takenAt_idx" ON "LibraryMediaInfo"("takenAt");
CREATE INDEX "LibraryMediaInfo_takenMinute_idx" ON "LibraryMediaInfo"("takenMinute");
CREATE INDEX "LibraryMediaInfo_autoTags_idx" ON "LibraryMediaInfo" USING GIN ("autoTags");
ALTER TABLE "LibraryMediaInfo" ADD CONSTRAINT "LibraryMediaInfo_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
