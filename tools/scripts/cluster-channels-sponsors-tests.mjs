import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const plans = read("apps/server/src/domains/youtube/channel-plan-routes.ts");
const sponsors = read("apps/server/src/domains/youtube/sponsor-routes.ts");
const variants = read("apps/server/src/domains/youtube/youtube-variants.ts");
const sync = read("apps/server/src/domains/youtube/youtube-sync.ts");
const schema = read("apps/server/prisma/schema.prisma");
const migration = read("apps/server/prisma/migrations/20261220090000_channel_plans_sponsors/migration.sql");
const server = read("apps/server/src/app/cluster-server.ts");
let checks = 0;
const check = (name, fn) => { fn(); checks += 1; };

check("every new table has a migration", () => {
  for (const model of ["ChannelVideoPlan", "ChannelClip", "YouTubeVariant", "Sponsor", "SponsorContact", "SponsorDeal", "SponsorDeliverable", "SponsorInvoice"]) {
    assert.match(schema, new RegExp(`model ${model} \\{`), model);
    assert.match(migration, new RegExp(`CREATE TABLE "${model}"`), model);
  }
  assert.match(migration, /ALTER TABLE "YouTubeComment" ADD COLUMN "cardId" TEXT;/);
});

check("routes are registered", () => {
  assert.match(server, /registerChannelPlanRoutes\(\{ app, prisma, authorization, logActivity \}\)/);
  assert.match(server, /registerSponsorRoutes\(\{ app, prisma, authorization, getCurrentUser, readSettings: \(\) => readSettings\(\), managers: youtubeManagers \}\)/);
});

check("a video project needs project edit access and Channels edit access to change", () => {
  assert.match(plans, /app\.put\("\/api\/projects\/:projectId\/channel"[\s\S]{0,300}projectFor\(request, reply, projectId, "edit"\)[\s\S]{0,120}tool\(request, reply, "edit"\)/);
  assert.match(plans, /z\.partialRecord\(z\.enum\(CHECK_KEYS\), z\.boolean\(\)\)/, "one checklist tick at a time is accepted");
});

check("the paid promotion item only applies to sponsored videos", () => {
  assert.match(plans, /\{ key: "disclosure", label: "Paid promotion disclosed", sponsored: true \}/);
  assert.match(plans, /UPLOAD_CHECKLIST\.filter\(\(item\) => !\("sponsored" in item\) \|\| sponsored\)/);
});

check("title changes found on sync are logged as tests", () => {
  assert.match(sync, /if \(stored && stored\.title !== video\.title\) await recordTitleChange\(/);
  assert.match(variants, /if \(!logged\) await prisma\.youTubeVariant\.create\(\{ data: \{ videoId: video\.videoId, kind: "title", value: previous, source: "sync"/);
  assert.match(variants, /isoDay\(from\) > isoDay\(until\)\) \{ period\.note = "Live for less than a day\."/, "YouTube only reports whole days");
});

check("comments become cards on a board the person can edit", () => {
  assert.match(plans, /app\.post\("\/api\/youtube\/comments\/:commentId\/card"[\s\S]{0,400}projectFor\(request, reply, projectId, "edit"\)/);
  assert.match(plans, /data: \{ cardId: card\.id, status: "done"/);
});

check("deal value and invoices are for people who manage Channels", () => {
  assert.match(sponsors, /\.\.\.\(money \? \{ valueCents: deal\.valueCents, currency: deal\.currency \} : \{\}\)/);
  assert.match(sponsors, /\.\.\.\(money \? \{ invoices:/);
  for (const route of ["sponsor-deals/:dealId/invoices", "sponsor-invoices/:invoiceId"]) assert.match(sponsors, new RegExp(`"/api/youtube/${route.replace(/[/:]/g, (c) => `\\${c}`)}"[\\s\\S]{0,120}tool\\(request, reply, "manage"\\)`), route);
});

check("sponsor contacts must be client accounts", () => {
  assert.match(sponsors, /where: \{ id: \{ in: userIds \}, accountType: "client", archived: false \}/);
});

check("the portal shows a sponsor only their own deals, and drafts only once sent", () => {
  assert.match(sponsors, /contacts: \{ some: \{ userId: user\.id \} \}/);
  assert.match(sponsors, /const DRAFT_VISIBLE = new Set\(\["review", "changes", "approved", "published"\]\)/);
  assert.match(sponsors, /invoices: deal\.invoices\.filter\(\(invoice: any\) => invoice\.sentAt \|\| invoice\.paidAt\)/, "unsent invoices stay private");
  assert.match(sponsors, /if \(row\.status !== "review"\) return reply\.code\(409\)/, "a draft is answered once");
  assert.match(sponsors, /refine\(\(value\) => value\.decision === "approve" \|\| Boolean\(value\.note\), "Say what should change\."\)/);
});

check("screens are wired", () => {
  const page = read("packages/renderer/src/features/youtube/YouTubeWorkspacePage.tsx");
  assert.match(page, /shown === "sponsors" \? <SponsorsPanel/);
  assert.match(read("packages/renderer/src/features/youtube/YouTubeInsights.tsx"), /<VariantTests videoId=\{video\.videoId\} \/>/);
  assert.match(read("packages/renderer/src/features/youtube/YouTubeWorkTabs.tsx"), /<ProductionPlans channelId=\{channelId\} canEdit=\{canEdit\} canManage=\{canManage\} \/>/);
  assert.match(read("packages/renderer/src/features/projects/ProjectOverviewDashboard.tsx"), /<ProjectYouTubeCard projectId=\{project\.id\} isVideo=\{isVideoType\} \/>/);
  const portal = read("packages/renderer/src/features/portal/ClientPortal.tsx");
  assert.match(portal, /VIEWS\.filter\(\(\[id\]\) => id !== "sponsorships" \|\| Boolean\(sponsorships\?\.length\)\)/, "only sponsor contacts see Sponsorships");
});

console.log(`channels and sponsors: ${checks} checks passed`);
