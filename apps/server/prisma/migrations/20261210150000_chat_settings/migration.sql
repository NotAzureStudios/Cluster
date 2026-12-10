-- Chat: per-conversation read receipts, typing and muting; important messages.
ALTER TABLE "ChatParticipant" ADD COLUMN "readReceipts" BOOLEAN, ADD COLUMN "typing" BOOLEAN, ADD COLUMN "mutedUntil" TIMESTAMP(3);
ALTER TABLE "ChatMessage" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'normal';
