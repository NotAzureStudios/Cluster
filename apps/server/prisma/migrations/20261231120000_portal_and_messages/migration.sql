-- Every ticket gets a number, in the order they came in.
CREATE SEQUENCE "PortalRequest_number_seq" AS INTEGER;
ALTER TABLE "PortalRequest" ADD COLUMN "number" INTEGER;
UPDATE "PortalRequest" r SET "number" = o.n FROM (SELECT "id", ROW_NUMBER() OVER (ORDER BY "createdAt", "id") AS n FROM "PortalRequest") o WHERE o."id" = r."id";
SELECT setval('"PortalRequest_number_seq"', GREATEST((SELECT COALESCE(MAX("number"), 0) FROM "PortalRequest"), 1), (SELECT COUNT(*) > 0 FROM "PortalRequest"));
ALTER TABLE "PortalRequest" ALTER COLUMN "number" SET NOT NULL, ALTER COLUMN "number" SET DEFAULT nextval('"PortalRequest_number_seq"');
ALTER SEQUENCE "PortalRequest_number_seq" OWNED BY "PortalRequest"."number";
CREATE UNIQUE INDEX "PortalRequest_number_key" ON "PortalRequest"("number");

ALTER TABLE "PortalRequest"
  ADD COLUMN "accessKey" TEXT,
  ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'private',
  ADD COLUMN "heldReason" TEXT,
  ADD COLUMN "publicTitle" TEXT,
  ADD COLUMN "publicBody" TEXT,
  ADD COLUMN "version" TEXT,
  ADD COLUMN "platform" TEXT,
  ADD COLUMN "fixedIn" TEXT,
  ADD COLUMN "duplicateOfId" TEXT,
  ADD COLUMN "votes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "contactCompany" TEXT,
  ADD COLUMN "contactId" TEXT,
  ADD COLUMN "pending" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "senderHash" TEXT,
  ADD COLUMN "cardStage" TEXT,
  ADD COLUMN "conversationId" TEXT,
  ADD COLUMN "lastFrom" TEXT NOT NULL DEFAULT 'requester',
  ADD COLUMN "studioRepliedAt" TIMESTAMP(3);
-- The old random codes and long keys are gone; the studio can make a new link for any ticket.
DROP INDEX "PortalRequest_code_key";
ALTER TABLE "PortalRequest" DROP COLUMN "code", DROP COLUMN "keyHash";

UPDATE "PortalRequest" SET "status" = CASE "status" WHEN 'open' THEN 'new' WHEN 'waiting' THEN 'new' WHEN 'resolved' THEN 'fixed' ELSE "status" END WHERE "kind" = 'bug';
UPDATE "PortalRequest" SET "status" = CASE "status" WHEN 'open' THEN 'new' WHEN 'waiting' THEN 'new' WHEN 'resolved' THEN 'done' ELSE "status" END WHERE "kind" = 'feedback';
UPDATE "PortalRequest" SET "kind" = 'support' WHERE "kind" = 'help';
UPDATE "PortalRequest" SET "kind" = 'idea', "category" = NULL WHERE "kind" = 'feedback';

CREATE TABLE "PortalRequestEvent" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '{}',
    "public" BOOLEAN NOT NULL DEFAULT false,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalRequestEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalRequestEvent_requestId_createdAt_idx" ON "PortalRequestEvent"("requestId", "createdAt");
ALTER TABLE "PortalRequestEvent" ADD CONSTRAINT "PortalRequestEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PortalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PortalRequestVote" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "voter" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalRequestVote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalRequestVote_requestId_voter_key" ON "PortalRequestVote"("requestId", "voter");
ALTER TABLE "PortalRequestVote" ADD CONSTRAINT "PortalRequestVote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PortalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PortalBlock" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalBlock_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalBlock_kind_value_key" ON "PortalBlock"("kind", "value");

CREATE TABLE "ContactChatLink" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "requestId" TEXT,
    "createdById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContactChatLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ContactChatLink_tokenHash_key" ON "ContactChatLink"("tokenHash");
CREATE INDEX "ContactChatLink_contactId_idx" ON "ContactChatLink"("contactId");
ALTER TABLE "ContactChatLink" ADD CONSTRAINT "ContactChatLink_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Chats: spaces for projects, teams and departments, and a chat for every ticket.
ALTER TABLE "ChatConversation"
  ADD COLUMN "spaceKey" TEXT,
  ADD COLUMN "note" TEXT,
  ADD COLUMN "noteAt" TIMESTAMP(3),
  ADD COLUMN "noteById" TEXT,
  ADD COLUMN "expireDays" INTEGER,
  ADD COLUMN "updates" TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN "checkIn" TEXT,
  ADD COLUMN "checkInAt" TIMESTAMP(3),
  ADD COLUMN "discordChannelId" TEXT,
  ADD COLUMN "discordChannelName" TEXT,
  ADD COLUMN "discordCursor" TEXT,
  ADD COLUMN "discordError" TEXT;
CREATE UNIQUE INDEX "ChatConversation_spaceKey_key" ON "ChatConversation"("spaceKey");
CREATE INDEX "ChatConversation_kind_lastMessageAt_idx" ON "ChatConversation"("kind", "lastMessageAt");
ALTER TABLE "ChatParticipant" ADD COLUMN "added" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "visitingUntil" TIMESTAMP(3);

ALTER TABLE "ChatMessage"
  ALTER COLUMN "authorId" DROP NOT NULL,
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'message',
  ADD COLUMN "data" TEXT NOT NULL DEFAULT '{}',
  ADD COLUMN "threadId" TEXT,
  ADD COLUMN "pinnedAt" TIMESTAMP(3),
  ADD COLUMN "pinnedById" TEXT,
  ADD COLUMN "decidedAt" TIMESTAMP(3),
  ADD COLUMN "decidedById" TEXT,
  ADD COLUMN "discordId" TEXT;
CREATE UNIQUE INDEX "ChatMessage_discordId_key" ON "ChatMessage"("discordId");
CREATE INDEX "ChatMessage_threadId_createdAt_idx" ON "ChatMessage"("threadId", "createdAt");
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChatPollVote" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "option" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatPollVote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChatPollVote_messageId_userId_option_key" ON "ChatPollVote"("messageId", "userId", "option");
ALTER TABLE "ChatPollVote" ADD CONSTRAINT "ChatPollVote_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatPollVote" ADD CONSTRAINT "ChatPollVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChatReminder" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "remindAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatReminder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChatReminder_userId_messageId_key" ON "ChatReminder"("userId", "messageId");
CREATE INDEX "ChatReminder_remindAt_idx" ON "ChatReminder"("remindAt");
ALTER TABLE "ChatReminder" ADD CONSTRAINT "ChatReminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatReminder" ADD CONSTRAINT "ChatReminder_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChatScheduledMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "sendAt" TIMESTAMP(3) NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatScheduledMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChatScheduledMessage_sendAt_idx" ON "ChatScheduledMessage"("sendAt");
CREATE INDEX "ChatScheduledMessage_conversationId_authorId_idx" ON "ChatScheduledMessage"("conversationId", "authorId");
ALTER TABLE "ChatScheduledMessage" ADD CONSTRAINT "ChatScheduledMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatScheduledMessage" ADD CONSTRAINT "ChatScheduledMessage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ChatAttachment"
  ADD COLUMN "state" TEXT NOT NULL DEFAULT 'uploading',
  ADD COLUMN "note" TEXT,
  ADD COLUMN "sealed" BOOLEAN NOT NULL DEFAULT false;
UPDATE "ChatAttachment" SET "state" = 'ready' WHERE "complete";
ALTER TABLE "ChatAttachment" DROP COLUMN "complete";
CREATE INDEX "ChatAttachment_state_createdAt_idx" ON "ChatAttachment"("state", "createdAt");

-- Each existing ticket's messages move into its chat: what was sent first, then the replies.
INSERT INTO "ChatConversation" ("id", "kind", "lastMessageAt", "createdAt", "updatedAt") SELECT 'tkt_' || "id", 'outside', "lastActivityAt", "createdAt", CURRENT_TIMESTAMP FROM "PortalRequest";
UPDATE "PortalRequest" SET "conversationId" = 'tkt_' || "id";
INSERT INTO "ChatMessage" ("id", "conversationId", "authorId", "body", "createdAt")
  SELECT 'open_' || r."id", 'tkt_' || r."id", u."id", r."body", r."createdAt" FROM "PortalRequest" r LEFT JOIN "User" u ON u."id" = r."requesterUserId"
  WHERE r."body" <> '' OR EXISTS (SELECT 1 FROM "PortalRequestAttachment" a WHERE a."requestId" = r."id");
INSERT INTO "ChatMessage" ("id", "conversationId", "authorId", "body", "data", "createdAt")
  SELECT m."id", 'tkt_' || m."requestId", u."id", m."body", CASE WHEN m."authorKind" = 'studio' AND u."id" IS NULL THEN '{"studio":true}' ELSE '{}' END, m."createdAt" FROM "PortalRequestMessage" m LEFT JOIN "User" u ON u."id" = m."authorUserId";
-- "portal:" files are still in the old portal folder, until the server encrypts and moves them.
INSERT INTO "ChatAttachment" ("id", "messageId", "fileName", "mimeType", "sizeBytes", "receivedBytes", "storagePath", "state", "createdAt")
  SELECT "id", 'open_' || "requestId", "fileName", "mimeType", "sizeBytes", "receivedBytes", 'portal:' || "storagePath", CASE WHEN "complete" THEN 'ready' ELSE 'uploading' END, "createdAt" FROM "PortalRequestAttachment";
UPDATE "PortalRequest" r SET "lastFrom" = CASE WHEN m."authorKind" = 'studio' THEN 'studio' ELSE 'requester' END FROM (SELECT DISTINCT ON ("requestId") "requestId", "authorKind" FROM "PortalRequestMessage" ORDER BY "requestId", "createdAt" DESC) m WHERE m."requestId" = r."id";
UPDATE "PortalRequest" r SET "studioRepliedAt" = m.at FROM (SELECT "requestId", MAX("createdAt") AS at FROM "PortalRequestMessage" WHERE "authorKind" = 'studio' GROUP BY "requestId") m WHERE m."requestId" = r."id";
INSERT INTO "ChatParticipant" ("id", "conversationId", "userId", "lastReadAt") SELECT 'tkp_' || r."id", 'tkt_' || r."id", r."assigneeUserId", CURRENT_TIMESTAMP FROM "PortalRequest" r JOIN "User" u ON u."id" = r."assigneeUserId";
INSERT INTO "PortalRequestEvent" ("id", "requestId", "type", "detail", "public", "createdAt") SELECT 'tke_' || "id", "id", 'created', '{}', true, "createdAt" FROM "PortalRequest";
DROP TABLE "PortalRequestAttachment";
DROP TABLE "PortalRequestMessage";
ALTER TABLE "PortalRequest" DROP COLUMN "body";

CREATE UNIQUE INDEX "PortalRequest_conversationId_key" ON "PortalRequest"("conversationId");
CREATE INDEX "PortalRequest_visibility_kind_projectId_lastActivityAt_idx" ON "PortalRequest"("visibility", "kind", "projectId", "lastActivityAt");
CREATE INDEX "PortalRequest_cardId_idx" ON "PortalRequest"("cardId");
CREATE INDEX "PortalRequest_contactId_idx" ON "PortalRequest"("contactId");
ALTER TABLE "PortalRequest" ADD CONSTRAINT "PortalRequest_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PortalRequest" ADD CONSTRAINT "PortalRequest_duplicateOfId_fkey" FOREIGN KEY ("duplicateOfId") REFERENCES "PortalRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Project" ADD COLUMN "publicPage" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "StudioAnnouncement" ADD COLUMN "projectId" TEXT;
