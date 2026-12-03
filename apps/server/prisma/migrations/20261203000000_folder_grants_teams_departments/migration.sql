-- Folder grants are additive and can name a person, a team or a department.
-- Legacy "none" rows were written for everyone an old dialog didn't pick and
-- never meant a block; they carry no access, so remove them.
DELETE FROM "FolderPermission" WHERE "access" = 'none';

ALTER TABLE "FolderPermission" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "FolderPermission" ADD COLUMN "teamId" TEXT;
ALTER TABLE "FolderPermission" ADD COLUMN "departmentId" TEXT;
ALTER TABLE "FolderPermission" ADD CONSTRAINT "FolderPermission_one_subject_check"
  CHECK (num_nonnulls("userId", "teamId", "departmentId") = 1);

CREATE UNIQUE INDEX "FolderPermission_folderId_teamId_key" ON "FolderPermission"("folderId", "teamId");
CREATE UNIQUE INDEX "FolderPermission_folderId_departmentId_key" ON "FolderPermission"("folderId", "departmentId");
CREATE INDEX "FolderPermission_teamId_idx" ON "FolderPermission"("teamId");
CREATE INDEX "FolderPermission_departmentId_idx" ON "FolderPermission"("departmentId");

ALTER TABLE "FolderPermission" ADD CONSTRAINT "FolderPermission_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "StudioTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FolderPermission" ADD CONSTRAINT "FolderPermission_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE CASCADE ON UPDATE CASCADE;
