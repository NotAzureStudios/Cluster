-- Projects shown on the player portal. An archived public project stays in the portal's archive.
ALTER TABLE "Project" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Project_isPublic_archived_idx" ON "Project"("isPublic", "archived");
