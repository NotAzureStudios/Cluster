#!/usr/bin/env node
// Public privacy policy and terms at /legal/privacy and /legal/terms.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const { registerPublicLegalRoutes, defaultLegalMarkdown } = await tsImport("../../apps/server/src/domains/legal/public-legal-routes.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const rows = new Map();
const prisma = { appSetting: {
  findUnique: async ({ where }) => rows.get(where.key) ?? null,
  upsert: async ({ where, create }) => { rows.set(where.key, { ...create, updatedAt: new Date("2026-12-12T00:00:00Z") }); },
  deleteMany: async ({ where }) => { rows.delete(where.key); },
} };
const routes = new Map();
const app = { get: (path, handler) => routes.set(`GET ${path}`, handler), put: (path, handler) => routes.set(`PUT ${path}`, handler) };
let admin = true;
const authorization = { requireAdmin: async (_request, reply) => { if (!admin) reply.code(403); return admin ? { id: "u1" } : null; } };
registerPublicLegalRoutes({ app, prisma, authorization, readSettings: async () => ({ studioName: "Azure Studios" }) });
const reply = () => ({ status: 200, header() { return this; }, code(status) { this.status = status; return this; }, send(body) { return body; } });

const privacy = await routes.get("GET /api/public/v1/legal/:document")({ params: { document: "privacy" } }, reply());
check("the privacy page works without signing in and names the studio", privacy.ok && privacy.studioName === "Azure Studios" && privacy.markdown.startsWith("# Privacy policy"));
check("the default privacy policy carries Google's Limited Use statement", /Google API Services User Data Policy/.test(defaultLegalMarkdown("privacy", "X")) && /Limited Use/.test(defaultLegalMarkdown("privacy", "X")));
const terms = await routes.get("GET /api/public/v1/legal/:document")({ params: { document: "terms" } }, reply());
check("the terms page has a default too", terms.markdown.startsWith("# Terms of service"));
await assert.rejects(() => routes.get("GET /api/public/v1/legal/:document")({ params: { document: "secrets" } }, reply()));
check("other documents aren't served", true);

await routes.get("PUT /api/admin/legal/:document")({ params: { document: "terms" }, body: { markdown: "# Our terms\n\nBe kind." } }, reply());
const edited = await routes.get("GET /api/public/v1/legal/:document")({ params: { document: "terms" } }, reply());
check("an admin's edit is what the public sees", edited.markdown === "# Our terms\n\nBe kind." && edited.updatedAt);
await routes.get("PUT /api/admin/legal/:document")({ params: { document: "terms" }, body: { markdown: "" } }, reply());
check("saving nothing goes back to the default", (await routes.get("GET /api/public/v1/legal/:document")({ params: { document: "terms" } }, reply())).markdown.startsWith("# Terms of service"));
admin = false;
const denied = reply();
await routes.get("PUT /api/admin/legal/:document")({ params: { document: "terms" }, body: { markdown: "x" } }, denied);
check("only admins can edit", denied.status === 403 && !rows.has("legal.terms"));

const app2 = readFileSync(new URL("../../packages/renderer/src/features/application/ClusterApplication.tsx", import.meta.url), "utf8");
check("the pages show before sign-in", app2.indexOf("if (legalDocument) return") < app2.indexOf("if (loading) return"));
check("sign-in links to both", /href="\/legal\/privacy"/.test(readFileSync(new URL("../../packages/renderer/src/features/auth/AuthScreens.tsx", import.meta.url), "utf8")) && /href="\/legal\/terms"/.test(readFileSync(new URL("../../packages/renderer/src/features/auth/AuthScreens.tsx", import.meta.url), "utf8")));

console.log(`\n${passed} public legal checks passed`);
