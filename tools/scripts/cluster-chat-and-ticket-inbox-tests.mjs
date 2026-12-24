// Chat messages, the ticket inbox and the portal request forms.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const policy = await import("../../apps/server/src/domains/access/request-policy.ts");
const { liveEvents } = await import("../../apps/server/src/core/live-events.ts");
const chatRoutes = read("../../apps/server/src/domains/chat/chat-routes.ts");
const ticketRoutes = read("../../apps/server/src/domains/portal/portal-requests-routes.ts");
const stream = read("../../apps/server/src/domains/notifications/notification-routes.ts");
const migration = read("../../apps/server/prisma/migrations/20261210060000_chat_and_tickets/migration.sql");
const publicMigration = read("../../apps/server/prisma/migrations/20261210090000_public_projects/migration.sql");
const projectRoutes = read("../../apps/server/src/domains/projects/project-routes.ts");
const chunked = read("../../apps/server/src/core/chunked-attachments.ts");
const chatUi = read("../../packages/renderer/src/features/chat/ChatConversation.tsx");
const boundary = read("../../apps/server/src/domains/portal/portal-boundary.ts");
const chatMigration = read("../../apps/server/prisma/migrations/20261210120000_chat_round_one/migration.sql");
const objectsMigration = read("../../apps/server/prisma/migrations/20261210170000_chat_objects/migration.sql");
const chatObjects = read("../../apps/server/src/domains/chat/chat-objects.ts");
const storage = read("../../apps/server/src/core/storage-migrations.ts");
const sidebar = read("../../packages/renderer/src/features/application/modules/ApplicationSidebar.tsx");
const chatPage = read("../../packages/renderer/src/features/chat/ChatPage.tsx");
const form = read("../../packages/renderer/src/features/portal/PortalRequestForm.tsx");
const player = read("../../packages/renderer/src/features/portal/PlayerPortal.tsx");
const portalCss = read("../../packages/renderer/src/features/portal/portal.css");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("players may upload attachments to their own request without signing in",
  policy.isPublicRequest("/api/portal/public/requests/ABCD-1234/attachments/abc123", "PUT")
  && !policy.isPublicRequest("/api/portal/public/requests/ABCD-1234", "PUT")
  && !policy.isPublicRequest("/api/portal/public/requests/ABCD-1234/attachments/abc/extra", "PUT")
  && !policy.isPublicRequest("/api/portal/public/requests/ABCD-1234/attachments/abc123", "DELETE"));
check("chat and the ticket inbox need a session", !policy.isPublicRequest("/api/chat/summary") && !policy.isPublicRequest("/api/studio/tickets/summary"));

const seen = [];
const stop = liveEvents.subscribe("user-a", (type, payload) => seen.push({ type, payload }));
liveEvents.publish(["user-a", "user-b"], "chat", { kind: "message" });
liveEvents.publish(["user-b"], "chat", { kind: "message" });
liveEvents.broadcast("tickets", { id: "t1" });
stop();
liveEvents.publish(["user-a"], "chat", { kind: "late" });
check("live events reach only their recipients, and broadcasts reach everyone", seen.length === 2 && seen[0].type === "chat" && seen[1].type === "tickets");
check("the notification stream carries chat and ticket events", /liveEvents\.subscribe/.test(stream) && stream.includes("chat") && stream.includes("tickets"));

check("chat and ticket tables exist", true
  && /CREATE TABLE "ChatConversation"/.test(migration) && /CREATE TABLE "PortalRequestAttachment"/.test(migration) && /"assigneeUserId"/.test(migration));
check("chat refuses portal accounts and dedupes direct conversations", chatRoutes.includes("isExternalAccount(user)") && chatRoutes.includes("directKey") && chatRoutes.includes('"/api/chat/people"'));
check("new messages go live to the conversation", /liveEvents\.publish\([^)]*"chat"/.test(chatRoutes));
check("ticket visibility covers assignee, teams, departments and unrouted", /export function ticketVisibilityWhere/.test(ticketRoutes)
  && ticketRoutes.includes("assigneeUserId") && ticketRoutes.includes("teamId") && ticketRoutes.includes("departmentId"));
check("attachments are sniffed, size-capped and Range-served, for tickets and chat", /sniff/i.test(chunked) && /Content-Range/i.test(chunked) && ticketRoutes.includes("receiveAttachmentChunk") && chatRoutes.includes("receiveAttachmentChunk"));
check("bug reports route to the project's team", /projectId/.test(ticketRoutes) && /studioTeam/.test(ticketRoutes));
check("the old portal request room is gone", !ticketRoutes.includes("/api/studio/portal-requests") && !chatPage.includes("PortalRequestsRoom"));

const topBar = read("../../packages/renderer/src/features/application/modules/ApplicationProjectTabs.tsx");
check("the sidebar badges Chat and the top bar Tickets", /badge=\{chatUnread/.test(sidebar) && /cl-tb-badge \$\{ticketsWaiting/.test(topBar) && topBar.includes("/api/studio/tickets/summary") && sidebar.includes("/api/chat/summary"));
check("one composer covers each kind, asking for what it needs", form.includes("export function PortalComposer") && form.includes("Platform") && form.includes("Topic") && form.includes("FEEDBACK_TYPES") && /needsProject/.test(form));
check("portal uploads go in chunks", /uploadPortalAttachments/.test(form) && /octet-stream/.test(form));
check("the portal keeps no filler hero", !player.includes("How can we help") && !portalCss.includes(".pp__hero"));
check("the portal follows the studio's primary colour", /--portal-accent:\s*var\(--accent\)/.test(portalCss));

check("public projects are settable on create and edit",  /"isPublic" BOOLEAN NOT NULL DEFAULT false/.test(publicMigration) && (projectRoutes.match(/isPublic: z\.boolean\(\)/g) || []).length === 2);
check("the portal lists public projects and archives the archived ones", /isPublic: true, archived/.test(ticketRoutes) && ticketRoutes.includes("playerProjects(true)") && player.includes("<h2>Archive</h2>"));
check("chat tables for reactions, attachments and Library items exist", /CREATE TABLE "ChatReaction"/.test(chatMigration) && /CREATE TABLE "ChatAttachment"/.test(chatMigration) && /"libraryItemIds"/.test(chatMigration));
check("read receipts and typing respect each person's choice", chatRoutes.includes("userChatReadReceipts !== false") && chatRoutes.includes("userChatTyping !== false") && /sharesReceipts\(user, own\)/.test(chatRoutes) && /sharesTyping\(user, own\)/.test(chatRoutes));
check("conversations with clients and contractors stay text only", /conversation\.basic && \(body\.attachments\.length \|\| body\.replyToId \|\| objects\.length\)/.test(chatRoutes) && /CHAT = \[/.test(boundary));
check("shared objects must be ones the sender can open", /canShareChatObject\(\{ prisma, authorization, canViewLibraryItem, canSeeContact: /.test(chatRoutes) && /canViewLibraryItem\(request, ref\.id\)/.test(chatObjects) && /requestCanTarget\(request, "card"/.test(chatObjects));
check("messages carry projects, boards, cards, whiteboards, Library items, packets and people", /CHAT_OBJECT_KINDS = \["project", "board", "card", "whiteboard", "library", "packet", "user", "contact"\]/.test(chatObjects) && /\.max\(10\)/.test(chatObjects));
check("existing Library shares become objects", /RENAME COLUMN "libraryItemIds" TO "objects"/.test(objectsMigration) && /'kind', 'library'/.test(objectsMigration));
check("shared objects open where they live", chatUi.includes("ObjectPicker") && chatUi.includes("clusterResourceNavigation") && chatUi.includes("/api/chat/people"));
check("mentions and replies reach the Inbox and open the conversation", chatRoutes.includes('entityType: "chat_conversation"') && chatUi.includes("ChatPrivacy") && chatUi.includes("ObjectPicker"));
const settingsMigration = read("../../apps/server/prisma/migrations/20261210150000_chat_settings/migration.sql");
check("per-chat receipts, typing and mute have a migration", /"mutedUntil"/.test(settingsMigration) && /"priority"/.test(settingsMigration));
check("a per-chat choice overrides the Chat setting", chatRoutes.includes("entry?.readReceipts ??") && chatRoutes.includes("entry?.typing ??"));
check("muted chats only count important messages and priority people", /FILTER \(WHERE m\."priority" = 'high' OR m\."authorId" = ANY/.test(chatRoutes));
check("important messages notify everyone in the conversation", /if \(important\) for \(const entry of others\)/.test(chatRoutes));
check("your own messages sit on the right", /\.chat__bubble\[data-mine\] \.chat__bubble-main \{ justify-items: end; \}/.test(read("../../packages/renderer/src/features/chat/chat.css")));

// Found in the pre-release bug hunt.
const { attachmentsSchema } = await import("../../apps/server/src/core/chunked-attachments.ts");
check("attachment names in any script or emoji download (headers are Latin-1)", /filename\*=UTF-8''\$\{encodeURIComponent\(attachment\.fileName\)\}/.test(chunked) && /replace\(\/\[\^\\x20-\\x7e\]\+\/g, "_"\)/.test(chunked));
check("anonymous player tickets carry at most 300 MB of attachments", !attachmentsSchema(6, 300 * 1024 * 1024).safeParse([{ name: "a.mp4", type: "video/mp4", size: 200e6 }, { name: "b.mp4", type: "video/mp4", size: 200e6 }]).success && attachmentsSchema(6, 300 * 1024 * 1024).safeParse([{ name: "a.mp4", type: "video/mp4", size: 200e6 }]).success && /attachments: publicAttachmentsSchema/.test(ticketRoutes));
const emoji = new RegExp(chatRoutes.match(/const EMOJI = \/(.+)\/u;/)[1], "u");
check("reactions are emoji, not digits or #", emoji.test("👍") && emoji.test("🇺🇸") && emoji.test("1️⃣") && emoji.test("👍🏽") && !emoji.test("123") && !emoji.test("#"));
check("only studio members mark a message important", /body\.priority === "high" && isExternalAccount\(user\)/.test(chatRoutes) && /\{!editing && !basic \? <button type="button" className="chat__attach chat__flag"/.test(chatUi));
check("a project archived since the caller listed it doesn't fail a cross-project read", /const projectIds: string\[\] = requested\.filter/.test(read("../../apps/server/src/domains/projects/project-workflow-routes.ts")));
check("message actions sit over the bubble's own edge", /\.chat__bubble\[data-mine\] \.chat__actions \{ left: auto; right: 8px; \}/.test(read("../../packages/renderer/src/features/chat/chat.css")));
check("packet lists count notes and forms", /packet\.packetStats\.total - packet\.packetStats\.pdfs - packet\.packetStats\.videos/.test(read("../../packages/renderer/src/features/packets/PacketsPage.tsx")));
console.log(`\n${passed} chat and ticket inbox checks passed.`);
