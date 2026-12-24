-- Sharing one Library item with people outside the studio.
CREATE TABLE "ResourceShare" (
    "id" TEXT NOT NULL,
    "libraryItemId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenSecret" TEXT NOT NULL,
    "linkRole" TEXT,
    "allowDownload" BOOLEAN NOT NULL DEFAULT true,
    "allowUpload" BOOLEAN NOT NULL DEFAULT false,
    "passwordHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "openCount" INTEGER NOT NULL DEFAULT 0,
    "lastOpenedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ResourceShare_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResourceShare_libraryItemId_key" ON "ResourceShare"("libraryItemId");
CREATE UNIQUE INDEX "ResourceShare_tokenHash_key" ON "ResourceShare"("tokenHash");
ALTER TABLE "ResourceShare" ADD CONSTRAINT "ResourceShare_libraryItemId_fkey" FOREIGN KEY ("libraryItemId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ResourceShareGuest" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'view',
    "codeHash" TEXT,
    "codeExpiresAt" TIMESTAMP(3),
    "codeAttempts" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResourceShareGuest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResourceShareGuest_shareId_email_key" ON "ResourceShareGuest"("shareId", "email");
ALTER TABLE "ResourceShareGuest" ADD CONSTRAINT "ResourceShareGuest_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "ResourceShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ResourceShareVisitor" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "guestId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "unlocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ResourceShareVisitor_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResourceShareVisitor_tokenHash_key" ON "ResourceShareVisitor"("tokenHash");
CREATE INDEX "ResourceShareVisitor_shareId_lastSeenAt_idx" ON "ResourceShareVisitor"("shareId", "lastSeenAt");
CREATE INDEX "ResourceShareVisitor_expiresAt_idx" ON "ResourceShareVisitor"("expiresAt");
ALTER TABLE "ResourceShareVisitor" ADD CONSTRAINT "ResourceShareVisitor_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "ResourceShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ResourceShareVisitor" ADD CONSTRAINT "ResourceShareVisitor_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "ResourceShareGuest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ResourceShareUpload" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "visitorId" TEXT NOT NULL,
    "parentId" TEXT NOT NULL,
    "noteId" TEXT,
    "fileName" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "receivedBytes" BIGINT NOT NULL DEFAULT 0,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResourceShareUpload_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ResourceShareUpload_shareId_createdAt_idx" ON "ResourceShareUpload"("shareId", "createdAt");
ALTER TABLE "ResourceShareUpload" ADD CONSTRAINT "ResourceShareUpload_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "ResourceShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EntityComment" ADD COLUMN "guestName" TEXT;
ALTER TABLE "EntityComment" ADD COLUMN "guestVisitorId" TEXT;
