-- Projects follow their type; "setup" holds only what a lead changed by hand.
ALTER TABLE "Project" ADD COLUMN "setup" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "Project" ADD COLUMN "stepsDone" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "Project" ADD COLUMN "seriesId" TEXT;
ALTER TABLE "Project" ADD COLUMN "coverItemId" TEXT;

CREATE TABLE "ProjectSeries" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectSeries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectSeries_workspaceId_name_key" ON "ProjectSeries"("workspaceId", "name");
ALTER TABLE "ProjectSeries" ADD CONSTRAINT "ProjectSeries_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "ProjectSeries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Project_seriesId_idx" ON "Project"("seriesId");

CREATE TABLE "ProjectReview" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "round" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'waiting',
  "subjectType" TEXT NOT NULL DEFAULT 'none',
  "subjectId" TEXT,
  "subjectTitle" TEXT,
  "note" TEXT,
  "approverIds" TEXT NOT NULL DEFAULT '[]',
  "everyone" BOOLEAN NOT NULL DEFAULT false,
  "requestedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectReview_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectReview_projectId_key_round_key" ON "ProjectReview"("projectId", "key", "round");
CREATE INDEX "ProjectReview_status_projectId_idx" ON "ProjectReview"("status", "projectId");
ALTER TABLE "ProjectReview" ADD CONSTRAINT "ProjectReview_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProjectReviewDecision" (
  "id" TEXT NOT NULL,
  "reviewId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectReviewDecision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectReviewDecision_reviewId_userId_key" ON "ProjectReviewDecision"("reviewId", "userId");
ALTER TABLE "ProjectReviewDecision" ADD CONSTRAINT "ProjectReviewDecision_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProjectReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "StoryChapter" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoryChapter_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StoryChapter_projectId_position_idx" ON "StoryChapter"("projectId", "position");
ALTER TABLE "StoryChapter" ADD CONSTRAINT "StoryChapter_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A story scene or a video script. The writing itself is a note in the Library.
CREATE TABLE "ProjectScript" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "noteId" TEXT NOT NULL,
  "chapterId" TEXT,
  "summary" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "position" INTEGER NOT NULL DEFAULT 0,
  "lockedVersionId" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectScript_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectScript_noteId_key" ON "ProjectScript"("noteId");
CREATE INDEX "ProjectScript_projectId_kind_position_idx" ON "ProjectScript"("projectId", "kind", "position");
ALTER TABLE "ProjectScript" ADD CONSTRAINT "ProjectScript_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectScript" ADD CONSTRAINT "ProjectScript_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectScript" ADD CONSTRAINT "ProjectScript_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "StoryChapter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Characters, places, factions, items and lore.
CREATE TABLE "StoryEntry" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "aliases" TEXT NOT NULL DEFAULT '[]',
  "summary" TEXT,
  "details" TEXT NOT NULL DEFAULT '{}',
  "pictureItemId" TEXT,
  "color" TEXT,
  "position" INTEGER NOT NULL DEFAULT 0,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StoryEntry_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StoryEntry_projectId_kind_position_idx" ON "StoryEntry"("projectId", "kind", "position");
ALTER TABLE "StoryEntry" ADD CONSTRAINT "StoryEntry_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Cards and Library files pinned to a scene or an entry.
CREATE TABLE "StoryLink" (
  "id" TEXT NOT NULL,
  "scriptId" TEXT,
  "entryId" TEXT,
  "targetType" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoryLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StoryLink_scriptId_targetType_targetId_key" ON "StoryLink"("scriptId", "targetType", "targetId");
CREATE UNIQUE INDEX "StoryLink_entryId_targetType_targetId_key" ON "StoryLink"("entryId", "targetType", "targetId");
ALTER TABLE "StoryLink" ADD CONSTRAINT "StoryLink_scriptId_fkey" FOREIGN KEY ("scriptId") REFERENCES "ProjectScript"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoryLink" ADD CONSTRAINT "StoryLink_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "StoryEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A video's ticked steps move from its channel plan to the project itself. A studio that had
-- its own list of video steps keeps it on the projects already using it.
UPDATE "Project" SET "stepsDone" = plan."steps" FROM "ChannelVideoPlan" plan WHERE plan."projectId" = "Project"."id";
UPDATE "Project" SET "setup" = '{"steps":' || setting."value" || '}'
  FROM "AppSetting" setting WHERE setting."key" = '_internal.youtube.videoSteps' AND setting."value" LIKE '[{%'
  AND EXISTS (SELECT 1 FROM "ChannelVideoPlan" plan WHERE plan."projectId" = "Project"."id");
DELETE FROM "AppSetting" WHERE "key" = '_internal.youtube.videoSteps';
ALTER TABLE "ChannelVideoPlan" DROP COLUMN "steps";

-- The type says what a new project is made with, so the studio-wide switches for it go.
DELETE FROM "AppSetting" WHERE "key" IN ('defaultCreateStarterBoard', 'defaultCreateStarterWhiteboard', 'defaultCreateStarterLibrary', 'defaultProjectBoardNameMode');
DELETE FROM "StudioConfigurationRevision" WHERE "requestedJson" LIKE '%defaultCreateStarter%';

-- Studios get the starter types next to their own. A starter they had already keeps everything they
-- changed in it, and takes the new name and description where they never did.
UPDATE "AppSetting" SET "value" = COALESCE((
  SELECT jsonb_agg(CASE
    WHEN entry->>'id' NOT IN ('general', 'video', 'game', 'software', 'creative') THEN entry - 'source'
    WHEN entry->>'label' IN ('Video Production', 'Game Development', 'Software Development', 'Design / Creative') THEN entry - 'source' - 'note' - 'label'
    ELSE entry - 'source' - 'note' END)
  FROM jsonb_array_elements("value"::jsonb) entry), '[]')::text
  WHERE "key" = 'projectTypePresets' AND "value" LIKE '[{%';
