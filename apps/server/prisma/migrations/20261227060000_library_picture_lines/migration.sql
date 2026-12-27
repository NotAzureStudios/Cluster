-- Where each line of text sits in a picture, so it can be selected in the viewer.
ALTER TABLE "LibraryMediaInfo" ADD COLUMN "pictureLines" JSONB;
