-- Library picture search: one CLIP embedding per picture or video thumbnail.
CREATE TABLE "LibraryPictureEmbedding" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "sourceChecksumSha256" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "vector" BYTEA NOT NULL,
    "device" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LibraryPictureEmbedding_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LibraryPictureEmbedding_itemId_key" ON "LibraryPictureEmbedding"("itemId");
CREATE INDEX "LibraryPictureEmbedding_model_updatedAt_idx" ON "LibraryPictureEmbedding"("model", "updatedAt");
ALTER TABLE "LibraryPictureEmbedding" ADD CONSTRAINT "LibraryPictureEmbedding_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
