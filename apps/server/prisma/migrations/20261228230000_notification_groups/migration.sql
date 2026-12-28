-- Who each notification is for, and whether it has been announced yet.
ALTER TABLE "NotificationInboxItem" ADD COLUMN "audience" TEXT;
ALTER TABLE "NotificationInboxItem" ADD COLUMN "announcedAt" TIMESTAMP(3);

UPDATE "NotificationInboxItem" SET
  "announcedAt" = "createdAt",
  "audience" = CASE
    WHEN "requiresAction" THEN 'needs'
    WHEN "entityType" = 'chat_conversation' THEN 'messages'
    WHEN "category" = 'mentions' OR "signal" IN ('mention', 'assignment', 'due') THEN 'needs'
    WHEN "tool" = 'system' OR "category" = 'system' OR "signal" IN ('security', 'digest') THEN 'system'
    WHEN "signal" = 'comment' THEN 'messages'
    WHEN "tool" = 'youtube' OR "signal" IN ('announcement', 'release') OR "entityType" = 'announcement' THEN 'studio'
    ELSE 'following'
  END;

CREATE INDEX "NotificationInboxItem_announcedAt_snoozedUntil_idx" ON "NotificationInboxItem"("announcedAt", "snoozedUntil");

-- Being given something isn't a question to answer, and waiting a week never made one critical.
UPDATE "NotificationInboxItem" SET "requiresAction" = false WHERE "signal" = 'assignment' AND "entityType" <> 'portal_request' AND "readAt" IS NOT NULL;
UPDATE "NotificationInboxItem" SET "priority" = 'high' WHERE "priority" = 'critical' AND "escalationLevel" >= 2;
UPDATE "NotificationInboxItem" SET "requiresAction" = false WHERE "metadata" LIKE '%"notificationSignal":"resolved"%';
UPDATE "NotificationInboxItem" SET "audience" = 'following' WHERE "metadata" LIKE '%"notificationSignal":"resolved"%';
