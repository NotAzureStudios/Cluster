-- Studio-wide colors for Library tags.
CREATE TABLE IF NOT EXISTS "LibraryTagColor" (
  "name" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LibraryTagColor_pkey" PRIMARY KEY ("name")
);
