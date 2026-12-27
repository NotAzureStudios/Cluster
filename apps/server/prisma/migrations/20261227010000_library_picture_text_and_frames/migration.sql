-- Library search reads the text in pictures, and looks at several moments of a video.
ALTER TABLE "LibraryMediaInfo" ADD COLUMN "pictureText" TEXT;
ALTER TABLE "LibraryMediaInfo" ADD COLUMN "pictureTextSearch" TEXT;
ALTER TABLE "LibraryMediaInfo" ADD COLUMN "textVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "LibraryPictureEmbedding" ADD COLUMN "frameTimes" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[];
ALTER TABLE "LibraryPictureEmbedding" ADD COLUMN "frameVectors" BYTEA;
