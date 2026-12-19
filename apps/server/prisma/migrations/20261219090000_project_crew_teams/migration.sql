-- Teams hold roles; projects add teams and put people into their roles, several per person.
ALTER TABLE "StudioTeam" ADD COLUMN "key" TEXT;
ALTER TABLE "StudioTeam" ADD COLUMN "areas" TEXT NOT NULL DEFAULT '[]';
CREATE UNIQUE INDEX "StudioTeam_workspaceId_key_key" ON "StudioTeam"("workspaceId", "key");

ALTER TABLE "TeamRole" ADD COLUMN "key" TEXT;
ALTER TABLE "TeamRole" ADD COLUMN "accessLevel" TEXT NOT NULL DEFAULT 'contribute';
ALTER TABLE "TeamRole" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ProjectCrewTeam" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectCrewTeam_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectCrewTeam_projectId_teamId_key" ON "ProjectCrewTeam"("projectId", "teamId");
CREATE INDEX "ProjectCrewTeam_teamId_idx" ON "ProjectCrewTeam"("teamId");
ALTER TABLE "ProjectCrewTeam" ADD CONSTRAINT "ProjectCrewTeam_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectCrewTeam" ADD CONSTRAINT "ProjectCrewTeam_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "StudioTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProjectCrewRole" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamRoleId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectCrewRole_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectCrewRole_projectId_userId_teamRoleId_key" ON "ProjectCrewRole"("projectId", "userId", "teamRoleId");
CREATE INDEX "ProjectCrewRole_projectId_idx" ON "ProjectCrewRole"("projectId");
CREATE INDEX "ProjectCrewRole_userId_idx" ON "ProjectCrewRole"("userId");
CREATE INDEX "ProjectCrewRole_teamRoleId_idx" ON "ProjectCrewRole"("teamRoleId");
ALTER TABLE "ProjectCrewRole" ADD CONSTRAINT "ProjectCrewRole_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectCrewRole" ADD CONSTRAINT "ProjectCrewRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectCrewRole" ADD CONSTRAINT "ProjectCrewRole_teamRoleId_fkey" FOREIGN KEY ("teamRoleId") REFERENCES "TeamRole"("id") ON DELETE CASCADE ON UPDATE CASCADE;
