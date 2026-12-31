-- Packets are read as pages, part by part. Parts have an order and sections,
-- publishing keeps a full copy, and progress is one tick per part.

-- Packet folders from before packets had settings of their own.
INSERT INTO "PacketDefinition" ("id", "libraryFolderId", "updatedAt")
SELECT 'pd' || md5(i."id"), i."id", CURRENT_TIMESTAMP FROM "LibraryItem" i
WHERE i."type" = 'folder' AND i."source" = 'packet' AND NOT EXISTS (SELECT 1 FROM "PacketDefinition" d WHERE d."libraryFolderId" = i."id");

ALTER TABLE "PacketDefinition"
  ADD COLUMN "coverColor" TEXT,
  ADD COLUMN "coverItemId" TEXT,
  ADD COLUMN "outsideJson" TEXT NOT NULL DEFAULT '{"mode":"none","targets":[]}',
  ADD COLUMN "startsFor" TEXT NOT NULL DEFAULT 'everyone',
  ADD COLUMN "exemptIds" TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN "cycle" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "liveReleaseId" TEXT,
  ADD COLUMN "editedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "kind" SET DEFAULT 'guide';
UPDATE "PacketDefinition" SET "kind" = 'guide' WHERE "kind" IN ('knowledge', 'procedure');

CREATE TABLE "PacketPart" (
  "id" TEXT NOT NULL,
  "packetDefinitionId" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "libraryItemId" TEXT,
  "policyId" TEXT,
  "url" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PacketPart_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PacketPart_packetDefinitionId_position_idx" ON "PacketPart"("packetDefinitionId", "position");
CREATE INDEX "PacketPart_libraryItemId_idx" ON "PacketPart"("libraryItemId");
CREATE INDEX "PacketPart_policyId_idx" ON "PacketPart"("policyId");
ALTER TABLE "PacketPart" ADD CONSTRAINT "PacketPart_packetDefinitionId_fkey" FOREIGN KEY ("packetDefinitionId") REFERENCES "PacketDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PacketPart" ADD CONSTRAINT "PacketPart_libraryItemId_fkey" FOREIGN KEY ("libraryItemId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PacketPart" ADD CONSTRAINT "PacketPart_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "StudioPolicy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What was in the folder becomes the parts, by name; the form that finished a packet comes last.
INSERT INTO "PacketPart" ("id", "packetDefinitionId", "position", "kind", "libraryItemId", "updatedAt")
SELECT 'pp' || md5(d."id" || i."id"), d."id", row_number() OVER (PARTITION BY d."id" ORDER BY lower(i."title"), i."id") - 1, 'item', i."id", CURRENT_TIMESTAMP
FROM "PacketDefinition" d JOIN "LibraryItem" i ON i."parentId" = d."libraryFolderId"
WHERE i."status" NOT IN ('archived', 'trashed', 'destroyed');
INSERT INTO "PacketPart" ("id", "packetDefinitionId", "position", "kind", "libraryItemId", "updatedAt")
SELECT 'pp' || md5(d."id" || i."id"), d."id", 100000, 'item', i."id", CURRENT_TIMESTAMP
FROM "PacketDefinition" d
JOIN LATERAL (SELECT "id" FROM "LibraryItem" WHERE "type" = 'form' AND "originRef" = d."completionFormId" AND "status" NOT IN ('archived', 'trashed', 'destroyed') ORDER BY "createdAt" LIMIT 1) i ON true
WHERE d."completionMode" = 'form'
ON CONFLICT ("id") DO NOTHING;

-- A real table for the length of this migration: Prisma commits after every statement.
CREATE TABLE "_PacketLive" AS
SELECT d."id", d."versionLabel" AS "label", d."completionMode" AS "mode",
  (SELECT r."id" FROM "PacketRelease" r WHERE r."packetDefinitionId" = d."id" AND r."revokedAt" IS NULL ORDER BY r."publishedAt" DESC LIMIT 1) AS "oldReleaseId",
  GREATEST(1, (SELECT count(*) FROM "PacketRelease" r WHERE r."packetDefinitionId" = d."id"))::integer AS "number",
  (SELECT r."publishedById" FROM "PacketRelease" r WHERE r."packetDefinitionId" = d."id" AND r."revokedAt" IS NULL ORDER BY r."publishedAt" DESC LIMIT 1) AS "publishedById"
FROM "PacketDefinition" d
WHERE EXISTS (SELECT 1 FROM "PacketPart" p WHERE p."packetDefinitionId" = d."id")
  AND (d."completionMode" <> 'none' OR EXISTS (SELECT 1 FROM "PacketRelease" r WHERE r."packetDefinitionId" = d."id" AND r."revokedAt" IS NULL));

-- Acknowledging a version and finishing a packet were two records. Now it's one.
ALTER TABLE "PacketCompletion" ADD COLUMN "releaseNumber" INTEGER NOT NULL DEFAULT 1, ADD COLUMN "current" BOOLEAN NOT NULL DEFAULT true;
UPDATE "PacketCompletion" c SET "releaseNumber" = l."number" FROM "_PacketLive" l WHERE l."id" = c."packetDefinitionId";
UPDATE "PacketCompletion" c SET "current" = false FROM "PacketDefinition" d WHERE d."id" = c."packetDefinitionId" AND c."packetVersionLabel" <> d."versionLabel";
INSERT INTO "PacketCompletion" ("id", "packetDefinitionId", "userId", "mode", "releaseNumber", "current", "completedAt", "updatedAt")
SELECT 'pc' || md5(a."id"), l."id", a."recipientId", 'read', l."number", true, a."acknowledgedAt", CURRENT_TIMESTAMP
FROM "_PacketLive" l JOIN "PacketReleaseAcknowledgment" a ON a."releaseId" = l."oldReleaseId" JOIN "User" u ON u."id" = a."recipientId"
WHERE l."mode" = 'none' AND NOT EXISTS (SELECT 1 FROM "PacketCompletion" c WHERE c."packetDefinitionId" = l."id" AND c."userId" = a."recipientId" AND c."current");

-- A version sent to chosen people stays required of them, and of nobody it already reached.
UPDATE "PacketDefinition" d SET "required" = true, "startsFor" = 'new', "exemptIds" = (
  SELECT COALESCE(json_agg(u."id"), '[]'::json)::text FROM "User" u
  WHERE NOT EXISTS (SELECT 1 FROM "PacketReleaseRequirement" q WHERE q."releaseId" = l."oldReleaseId" AND q."recipientId" = u."id"))
FROM "_PacketLive" l
WHERE l."id" = d."id" AND NOT (d."required" AND d."completionMode" <> 'none')
  AND EXISTS (SELECT 1 FROM "PacketReleaseRequirement" q WHERE q."releaseId" = l."oldReleaseId");
UPDATE "PacketDefinition" SET "required" = false WHERE "required" AND "completionMode" = 'none' AND "startsFor" = 'everyone';
UPDATE "StudioKnowledgeAssignment" s SET "versionKey" = '1' FROM "PacketDefinition" d
WHERE s."resourceKind" = 'packet' AND s."resourceId" = d."libraryFolderId" AND s."versionKey" = d."versionLabel";

DELETE FROM "LibraryBacklink" WHERE "sourceResourceKind" = 'packet_release';
DROP TABLE "PacketReleaseReminderDelivery";
DROP TABLE "PacketReleaseRequirement";
DROP TABLE "PacketReleaseAcknowledgment";
DROP TABLE "PacketDeliveryReceipt";
DROP TABLE "PacketReleaseDerivative";
DROP TABLE "PacketRelease";
DROP INDEX "PacketCompletion_formSubmissionId_idx";
DROP INDEX "PacketCompletion_packetDefinitionId_completedAt_idx";
ALTER TABLE "PacketCompletion" DROP COLUMN "mode", DROP COLUMN "formSubmissionId", DROP COLUMN "packetVersionLabel", DROP COLUMN "evidenceJson";
DROP INDEX "PacketDefinition_completionFormId_idx";
ALTER TABLE "PacketDefinition" DROP COLUMN "versionLabel", DROP COLUMN "completionMode", DROP COLUMN "completionFormId";

CREATE TABLE "PacketRelease" (
  "id" TEXT NOT NULL,
  "packetDefinitionId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "changesJson" TEXT NOT NULL DEFAULT '[]',
  "publishedById" TEXT,
  "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PacketRelease_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PacketRelease_packetDefinitionId_number_key" ON "PacketRelease"("packetDefinitionId", "number");
ALTER TABLE "PacketRelease" ADD CONSTRAINT "PacketRelease_packetDefinitionId_fkey" FOREIGN KEY ("packetDefinitionId") REFERENCES "PacketDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PacketReleasePart" (
  "id" TEXT NOT NULL,
  "releaseId" TEXT NOT NULL,
  "partId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "hash" TEXT NOT NULL,
  "content" TEXT,
  "look" TEXT,
  "url" TEXT,
  "libraryItemId" TEXT,
  "policyId" TEXT,
  "fileName" TEXT,
  "fileStore" TEXT,
  "originalName" TEXT,
  "mimeType" TEXT,
  "extension" TEXT,
  "sizeBytes" INTEGER,
  "checksum" TEXT,
  CONSTRAINT "PacketReleasePart_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PacketReleasePart_releaseId_partId_key" ON "PacketReleasePart"("releaseId", "partId");
CREATE INDEX "PacketReleasePart_libraryItemId_idx" ON "PacketReleasePart"("libraryItemId");
ALTER TABLE "PacketReleasePart" ADD CONSTRAINT "PacketReleasePart_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "PacketRelease"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PacketTick" (
  "packetDefinitionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "partId" TEXT NOT NULL,
  "hash" TEXT NOT NULL,
  "tickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PacketTick_pkey" PRIMARY KEY ("packetDefinitionId", "userId", "partId")
);
CREATE INDEX "PacketTick_userId_idx" ON "PacketTick"("userId");
ALTER TABLE "PacketTick" ADD CONSTRAINT "PacketTick_packetDefinitionId_fkey" FOREIGN KEY ("packetDefinitionId") REFERENCES "PacketDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PacketTick" ADD CONSTRAINT "PacketTick_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PacketReader" (
  "packetDefinitionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "partId" TEXT,
  "openedAt" TIMESTAMP(3),
  "remindedAt" TIMESTAMP(3),
  CONSTRAINT "PacketReader_pkey" PRIMARY KEY ("packetDefinitionId", "userId")
);
CREATE INDEX "PacketReader_userId_idx" ON "PacketReader"("userId");
ALTER TABLE "PacketReader" ADD CONSTRAINT "PacketReader_packetDefinitionId_fkey" FOREIGN KEY ("packetDefinitionId") REFERENCES "PacketDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PacketReader" ADD CONSTRAINT "PacketReader_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Packets people could already read stay readable: publish what's in them today.
INSERT INTO "PacketRelease" ("id", "packetDefinitionId", "number", "publishedById")
SELECT 'pr' || md5(l."id"), l."id", l."number", l."publishedById" FROM "_PacketLive" l;
INSERT INTO "PacketReleasePart" ("id", "releaseId", "partId", "position", "kind", "type", "title", "hash", "content", "url", "libraryItemId", "fileName", "fileStore", "originalName", "mimeType", "extension", "sizeBytes", "checksum")
SELECT 'pq' || md5(p."id"), 'pr' || md5(l."id"), p."id", p."position", 'item', i."type", CASE WHEN i."type" = 'file' THEN btrim(regexp_replace(i."title", '_+', ' ', 'g')) ELSE i."title" END,
  encode(sha256(convert_to(concat_ws(E'\n', i."type", COALESCE(i."checksumSha256", ''), COALESCE(i."externalUrl", ''), i."id",
    CASE WHEN i."type" IN ('note', 'deck', 'grid') THEN COALESCE(i."body", '') ELSE '' END), 'UTF8')), 'hex'),
  CASE WHEN i."type" IN ('note', 'deck', 'grid') THEN COALESCE(i."body", '') END,
  i."externalUrl", i."id", i."fileName", i."fileStore", i."originalName", i."mimeType", i."extension", i."sizeBytes", i."checksumSha256"
FROM "_PacketLive" l JOIN "PacketPart" p ON p."packetDefinitionId" = l."id" JOIN "LibraryItem" i ON i."id" = p."libraryItemId"
WHERE i."classification" NOT IN ('confidential', 'restricted')
  AND NOT EXISTS (SELECT 1 FROM "PersonnelRecordAttachment" a WHERE a."libraryItemId" = i."id");
UPDATE "PacketDefinition" d SET "liveReleaseId" = 'pr' || md5(d."id") FROM "_PacketLive" l WHERE l."id" = d."id";
CREATE UNIQUE INDEX "PacketDefinition_liveReleaseId_key" ON "PacketDefinition"("liveReleaseId");
ALTER TABLE "PacketDefinition" ADD CONSTRAINT "PacketDefinition_liveReleaseId_fkey" FOREIGN KEY ("liveReleaseId") REFERENCES "PacketRelease"("id") ON DELETE SET NULL ON UPDATE CASCADE;
INSERT INTO "LibraryBacklink" ("id", "itemId", "sourceResourceKind", "sourceResourceId", "relationKind", "label", "updatedAt")
SELECT 'pb' || md5(r."id"), r."libraryItemId", 'packet_release', r."releaseId", 'published_source', 'Packet', CURRENT_TIMESTAMP FROM "PacketReleasePart" r WHERE r."libraryItemId" IS NOT NULL
ON CONFLICT DO NOTHING;

-- Whoever finished one has every part ticked.
INSERT INTO "PacketTick" ("packetDefinitionId", "userId", "partId", "hash", "tickedAt")
SELECT c."packetDefinitionId", c."userId", q."partId", q."hash", max(c."completedAt")
FROM "PacketCompletion" c JOIN "PacketRelease" r ON r."packetDefinitionId" = c."packetDefinitionId" JOIN "PacketReleasePart" q ON q."releaseId" = r."id"
WHERE c."current" GROUP BY 1, 2, 3, 4;

DROP TABLE "_PacketLive";
