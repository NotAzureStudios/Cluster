import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AuthorizationService } from "../access/authorization.js";

/**
 * The studio's public privacy policy and terms, shown at /legal/privacy and
 * /legal/terms without signing in (Google's sign-in setup links to them).
 * Admins edit them in Studio Settings › Privacy; until then a plain default
 * describes what Cluster does.
 */
export const LEGAL_DOCUMENTS = ["privacy", "terms"] as const;
type LegalDocument = (typeof LEGAL_DOCUMENTS)[number];
const key = (document: LegalDocument) => `legal.${document}`;

export function defaultLegalMarkdown(document: LegalDocument, studio: string) {
  // The studio's name once, at the top; "we" after that.
  if (document === "privacy") return `# Privacy policy

${studio} ("we") runs Cluster on its own server to manage projects, files, chat and YouTube channels. This policy covers the people who use it.

## What we keep
- Your account: name, email, profile photo and sign-in details.
- What you add: projects, tasks, files, messages, forms and calendar events.
- Activity needed to run and secure the service, such as sign-ins and changes.

## Google and YouTube
When an admin connects a YouTube channel, Cluster reads the channel's videos, comments, analytics and, for monetized channels, revenue reports. Revenue is visible only to people who manage channels. If the admin also allows changes, people who manage channels can edit and upload videos, answer and hide comments, and manage playlists and captions; Cluster changes something on YouTube only when one of them does it. That data is used only to run the channel and link videos to projects inside Cluster. It is never sold, never used for ads, and never shared with anyone outside our team.

Cluster's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

You can disconnect a channel in Cluster at any time, or remove access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions). Disconnecting deletes the stored access.

## Where it lives
Everything is stored on our own server. Nothing is sold or shared with advertisers.

## Your choices
To see, correct, export or delete your data, ask one of our admins.
`;
  return `# Terms of service

${studio} ("we") uses Cluster as its internal workspace. By signing in you agree to these terms.

- Use it for our work, and keep your sign-in to yourself.
- Don't upload anything you don't have the right to share.
- Admins can change or remove access, content and features at any time.
- Cluster is provided as is, without warranties.
- These terms may change; the date at the top of this page shows the latest version.
`;
}

export function registerPublicLegalRoutes(deps: {
  app: FastifyInstance;
  prisma: any;
  authorization: AuthorizationService;
  readSettings: () => Promise<any>;
}) {
  const { app, prisma, authorization, readSettings } = deps;
  const documentParam = z.object({ document: z.enum(LEGAL_DOCUMENTS) });

  async function load(document: LegalDocument) {
    const [settings, row] = await Promise.all([readSettings(), prisma.appSetting.findUnique({ where: { key: key(document) } })]);
    const studio = String(settings.studioName || settings.workspaceName || "The studio").slice(0, 120);
    const markdown = row ? String(row.value) : "";
    return { studio, markdown, custom: Boolean(markdown.trim()), updatedAt: row?.updatedAt ?? null };
  }

  app.get("/api/public/v1/legal/:document", async (request, reply) => {
    const { document } = documentParam.parse(request.params);
    const { studio, markdown, custom, updatedAt } = await load(document);
    reply.header("Cache-Control", "public, max-age=300");
    return { ok: true, document, studioName: studio, markdown: custom ? markdown : defaultLegalMarkdown(document, studio), updatedAt };
  });

  app.get("/api/admin/legal/:document", async (request, reply) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    const { document } = documentParam.parse(request.params);
    const { studio, markdown, custom, updatedAt } = await load(document);
    return { ok: true, document, markdown: custom ? markdown : defaultLegalMarkdown(document, studio), custom, updatedAt };
  });

  app.put("/api/admin/legal/:document", async (request, reply) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    const { document } = documentParam.parse(request.params);
    const { markdown } = z.object({ markdown: z.string().max(60_000) }).strict().parse(request.body);
    // Saving the default back (or nothing) returns the page to the default.
    if (!markdown.trim()) {
      await prisma.appSetting.deleteMany({ where: { key: key(document) } });
    } else {
      await prisma.appSetting.upsert({ where: { key: key(document) }, create: { key: key(document), value: markdown }, update: { value: markdown } });
    }
    return { ok: true };
  });
}
