-- Duplicate finder groups Library files by content checksum.
CREATE INDEX IF NOT EXISTS "LibraryItem_checksumSha256_idx" ON "LibraryItem"("checksumSha256");
