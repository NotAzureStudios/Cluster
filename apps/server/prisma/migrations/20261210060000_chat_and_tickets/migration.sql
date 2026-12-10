-- Chat: direct and group conversations between studio members.
CREATE TABLE "ChatConversation" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'direct',
    "title" TEXT,
    "directKey" TEXT,
    "createdById" TEXT,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChatConversation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChatConversation_directKey_key" ON "ChatConversation"("directKey");
CREATE INDEX "ChatConversation_lastMessageAt_idx" ON "ChatConversation"("lastMessageAt");

CREATE TABLE "ChatParticipant" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatParticipant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChatParticipant_conversationId_userId_key" ON "ChatParticipant"("conversationId", "userId");
CREATE INDEX "ChatParticipant_userId_idx" ON "ChatParticipant"("userId");
ALTER TABLE "ChatParticipant" ADD CONSTRAINT "ChatParticipant_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatParticipant" ADD CONSTRAINT "ChatParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChatMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChatMessage_conversationId_createdAt_idx" ON "ChatMessage"("conversationId", "createdAt");
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tickets: portal requests are routed to a team, department or person and claimed.
ALTER TABLE "PortalRequest" ADD COLUMN "category" TEXT;
ALTER TABLE "PortalRequest" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE "PortalRequest" ADD COLUMN "assigneeUserId" TEXT;
ALTER TABLE "PortalRequest" ADD COLUMN "teamId" TEXT;
ALTER TABLE "PortalRequest" ADD COLUMN "departmentId" TEXT;
ALTER TABLE "PortalRequest" ADD COLUMN "claimedAt" TIMESTAMP(3);
ALTER TABLE "PortalRequest" ADD COLUMN "firstResponseAt" TIMESTAMP(3);
CREATE INDEX "PortalRequest_assigneeUserId_status_idx" ON "PortalRequest"("assigneeUserId", "status");
CREATE INDEX "PortalRequest_teamId_status_idx" ON "PortalRequest"("teamId", "status");
CREATE INDEX "PortalRequest_departmentId_status_idx" ON "PortalRequest"("departmentId", "status");

-- Pictures and videos sent with a portal request.
CREATE TABLE "PortalRequestAttachment" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "receivedBytes" INTEGER NOT NULL DEFAULT 0,
    "storagePath" TEXT NOT NULL,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalRequestAttachment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalRequestAttachment_requestId_idx" ON "PortalRequestAttachment"("requestId");
ALTER TABLE "PortalRequestAttachment" ADD CONSTRAINT "PortalRequestAttachment_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PortalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
