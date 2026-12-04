ALTER TABLE "LibraryItem" ADD COLUMN "fileStore" TEXT NOT NULL DEFAULT 'library';
CREATE INDEX "LibraryItem_status_fileStore_idx" ON "LibraryItem"("status", "fileStore");
