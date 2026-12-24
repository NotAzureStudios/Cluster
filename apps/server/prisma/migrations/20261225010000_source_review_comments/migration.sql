-- Reviews can carry the work they cover and comments on single lines.
ALTER TABLE "SourceArtifactLink" ADD COLUMN "reviewId" TEXT;
CREATE INDEX "SourceArtifactLink_reviewId_idx" ON "SourceArtifactLink"("reviewId");
ALTER TABLE "SourceArtifactLink" ADD CONSTRAINT "SourceArtifactLink_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "SourceReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SourceReviewComment" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threadId" TEXT,
    "path" TEXT NOT NULL,
    "side" TEXT NOT NULL DEFAULT 'new',
    "line" INTEGER NOT NULL,
    "lineText" TEXT NOT NULL DEFAULT '',
    "revision" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SourceReviewComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SourceReviewComment_reviewId_createdAt_idx" ON "SourceReviewComment"("reviewId", "createdAt");
CREATE INDEX "SourceReviewComment_threadId_idx" ON "SourceReviewComment"("threadId");
ALTER TABLE "SourceReviewComment" ADD CONSTRAINT "SourceReviewComment_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "SourceReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SourceReviewComment" ADD CONSTRAINT "SourceReviewComment_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "SourceReviewComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
