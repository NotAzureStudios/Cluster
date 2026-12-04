-- Each project has its own team, kept in step with the project's members.
ALTER TABLE "StudioTeam" ADD COLUMN "projectId" TEXT;
CREATE UNIQUE INDEX "StudioTeam_projectId_key" ON "StudioTeam"("projectId");
