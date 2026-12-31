-- A studio's worth of 3.1 data for Test-Server-Update-Starts.ps1, including the
-- odd rows a real one collects: people who left, empty text, files nobody finished.
BEGIN;
INSERT INTO "User" ("id", "username", "updatedAt") SELECT 'bt_u' || n, 'boot-test-' || n, now() FROM generate_series(1, 4) n;
INSERT INTO "LibraryItem" ("id", "title", "type", "source", "updatedAt") VALUES
  ('bt_f1', 'Welcome', 'folder', 'packet', now()), ('bt_f2', 'Handbook', 'folder', 'packet', now()), ('bt_f3', 'Safety', 'folder', 'packet', now()),
  ('bt_f4', 'No settings', 'folder', 'packet', now()), ('bt_f5', 'Empty', 'folder', 'packet', now());
INSERT INTO "LibraryItem" ("id", "title", "type", "parentId", "body", "originRef", "externalUrl", "classification", "status", "sizeBytes", "fileName", "updatedAt") VALUES
  ('bt_i1', 'Read me', 'note', 'bt_f1', 'Hello', NULL, NULL, 'internal', 'active', NULL, NULL, now()),
  ('bt_i2', 'Read me', 'note', 'bt_f1', NULL, NULL, NULL, 'internal', 'active', NULL, NULL, now()),
  ('bt_i3', 'big_video__file', 'file', 'bt_f2', NULL, NULL, NULL, 'internal', 'active', 2147483647, 'a/b.mp4', now()),
  ('bt_i4', 'Pay', 'file', 'bt_f2', NULL, NULL, NULL, 'confidential', 'active', 10, 'a/c.pdf', now()),
  ('bt_i5', 'Site', 'link', 'bt_f3', NULL, NULL, 'https://example.com', 'internal', 'active', NULL, NULL, now()),
  ('bt_i6', 'Old', 'note', 'bt_f3', 'x', NULL, NULL, 'internal', 'trashed', NULL, NULL, now()),
  ('bt_i7', 'Quiz', 'form', 'bt_f1', NULL, 'bt_form', NULL, 'internal', 'active', NULL, NULL, now()),
  ('bt_i8', 'Notes', 'note', 'bt_f4', '', NULL, NULL, 'internal', 'active', NULL, NULL, now());
INSERT INTO "PacketDefinition" ("id", "libraryFolderId", "kind", "versionLabel", "completionMode", "completionFormId", "required", "updatedAt") VALUES
  ('bt_d1', 'bt_f1', 'onboarding', '2.0', 'form', 'bt_form', true, now()), ('bt_d2', 'bt_f2', 'knowledge', '1.1', 'none', NULL, true, now()),
  ('bt_d3', 'bt_f3', 'procedure', '1.0', 'acknowledge', NULL, false, now()), ('bt_d5', 'bt_f5', 'knowledge', '1.0', 'acknowledge', 'gone', false, now());
INSERT INTO "PacketRelease" ("id", "packetDefinitionId", "versionLabel", "manifestJson", "manifestSha256", "publishedById", "revokedAt") VALUES
  ('bt_r1', 'bt_d2', '1.0', '{}', 'a', 'bt_u1', now()), ('bt_r2', 'bt_d2', '1.1', '{}', 'b', 'somebody who left', NULL), ('bt_r3', 'bt_d3', '1.0', '{}', 'c', NULL, NULL), ('bt_r5', 'bt_d5', '1.0', '{}', 'd', NULL, NULL);
INSERT INTO "PacketReleaseAcknowledgment" ("id", "releaseId", "recipientId", "versionLabel", "manifestSha256") VALUES
  ('bt_a1', 'bt_r2', 'bt_u1', '1.1', 'b'), ('bt_a2', 'bt_r2', 'somebody who left', '1.1', 'b'), ('bt_a3', 'bt_r1', 'bt_u1', '1.0', 'a');
INSERT INTO "PacketReleaseRequirement" ("id", "releaseId", "recipientId", "assignedById", "manifestSha256") VALUES ('bt_q1', 'bt_r2', 'bt_u2', 'bt_u1', 'b'), ('bt_q2', 'bt_r2', 'somebody who left', 'bt_u1', 'b');
INSERT INTO "PacketReleaseReminderDelivery" ("id", "requirementId", "releaseId", "recipientId", "sentById", "manifestSha256") VALUES ('bt_m1', 'bt_q1', 'bt_r2', 'bt_u2', 'bt_u1', 'b');
INSERT INTO "PacketDeliveryReceipt" ("id", "releaseId", "recipientId", "kind", "derivativeHash", "sizeBytes") VALUES ('bt_v1', 'bt_r2', 'bt_u2', 'viewed', 'x', 1);
INSERT INTO "PacketCompletion" ("id", "packetDefinitionId", "userId", "mode", "packetVersionLabel", "updatedAt") VALUES
  ('bt_c1', 'bt_d1', 'bt_u1', 'form', '1.0', now()), ('bt_c2', 'bt_d1', 'bt_u1', 'form', '2.0', now()), ('bt_c3', 'bt_d1', 'bt_u1', 'form', '2.0', now()), ('bt_c4', 'bt_d3', 'bt_u3', 'acknowledge', '1.0', now());
INSERT INTO "StudioKnowledgeAssignment" ("id", "userId", "resourceKind", "resourceId", "versionKey", "updatedAt") VALUES ('bt_s1', 'bt_u1', 'packet', 'bt_f1', '2.0', now()), ('bt_s2', 'bt_u2', 'packet', 'bt_f1', '1.0', now());
INSERT INTO "LibraryBacklink" ("id", "itemId", "sourceResourceKind", "sourceResourceId", "updatedAt") VALUES ('bt_b1', 'bt_i3', 'packet_release', 'bt_r2', now());

INSERT INTO "PortalRequest" ("id", "code", "keyHash", "kind", "title", "body", "status", "requesterUserId", "assigneeUserId", "updatedAt")
SELECT 'bt_p' || n, 'BT-' || n, 'k', (ARRAY['bug', 'feedback', 'help', 'application', 'client'])[1 + n % 5], 'Ticket ' || n, CASE WHEN n % 3 = 0 THEN '' ELSE 'Text ' || n END,
  (ARRAY['open', 'waiting', 'resolved', 'closed'])[1 + n % 4], CASE WHEN n % 4 = 0 THEN 'somebody who left' WHEN n % 4 = 1 THEN 'bt_u1' END, CASE WHEN n % 5 = 0 THEN 'somebody who left' WHEN n % 5 = 1 THEN 'bt_u2' END, now()
FROM generate_series(1, 60) n;
INSERT INTO "PortalRequestMessage" ("id", "requestId", "authorKind", "authorUserId", "body")
SELECT 'bt_pm' || n, 'bt_p' || (1 + n % 60), CASE WHEN n % 2 = 0 THEN 'studio' ELSE 'requester' END, CASE WHEN n % 6 = 0 THEN 'somebody who left' WHEN n % 6 = 2 THEN 'bt_u1' END, 'Reply ' || n FROM generate_series(1, 200) n;
INSERT INTO "PortalRequestAttachment" ("id", "requestId", "fileName", "mimeType", "sizeBytes", "receivedBytes", "storagePath", "complete") VALUES
  ('bt_x1', 'bt_p3', 'shot.png', 'image/png', 10, 10, 'bt_p3/bt_x1-shot.png', true), ('bt_x2', 'bt_p1', 'clip.mp4', 'video/mp4', 100, 4, 'bt_p1/bt_x2-clip.mp4', false);

INSERT INTO "ChatConversation" ("id", "updatedAt") VALUES ('bt_cc', now());
INSERT INTO "ChatParticipant" ("id", "conversationId", "userId") VALUES ('bt_cp1', 'bt_cc', 'bt_u1'), ('bt_cp2', 'bt_cc', 'bt_u2');
INSERT INTO "ChatMessage" ("id", "conversationId", "authorId", "body") VALUES ('bt_cm1', 'bt_cc', 'bt_u1', 'Hi'), ('bt_cm2', 'bt_cc', 'bt_u2', '');
INSERT INTO "ChatAttachment" ("id", "messageId", "fileName", "mimeType", "sizeBytes", "receivedBytes", "storagePath", "complete") VALUES
  ('bt_ca1', 'bt_cm1', 'a.png', 'image/png', 10, 10, 'bt_cm1/bt_ca1-a.png', true), ('bt_ca2', 'bt_cm2', 'b.png', 'image/png', 10, 3, 'bt_cm2/bt_ca2-b.png', false);
COMMIT;
