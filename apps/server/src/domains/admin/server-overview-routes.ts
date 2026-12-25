import { z } from "zod";
import { serverReleaseNotes } from "../../core/server-release-notes.js";
import type { createServerOverviewRuntime } from "../../core/server-overview.js";

const versionSchema = z.string().trim().regex(/^v?\d+\.\d+\.\d+$/);

export function registerServerOverviewRoutes(deps: {
  app: any;
  authorization: { requireAdmin: (request: any, reply: any) => Promise<any> };
  overview: ReturnType<typeof createServerOverviewRuntime>;
  clusterVersion: string;
  /** Only an owner can start an update. */
  isOwner: (request: any) => Promise<boolean>;
}) {
  const { app, authorization, overview, clusterVersion, isOwner } = deps;

  app.get("/api/admin/server-overview", async (request: any, reply: any) => {
    if (!await authorization.requireAdmin(request, reply)) return;
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, owner: await isOwner(request), overview: await overview.read() };
  });

  // Checks what's normally cached, the web address and the backup folder, now.
  app.post("/api/admin/server-overview/check", async (request: any, reply: any) => {
    if (!await authorization.requireAdmin(request, reply)) return;
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, owner: await isOwner(request), overview: await overview.refresh(true) };
  });

  // What changed: up to a release that's ready to install, or in this one.
  app.get("/api/admin/server-updates/notes", async (request: any, reply: any) => {
    if (!await authorization.requireAdmin(request, reply)) return;
    const query = z.object({ to: versionSchema.optional(), from: versionSchema.optional() }).parse(request.query ?? {});
    reply.header("Cache-Control", "private, max-age=300");
    try {
      return { ok: true, version: clusterVersion, releases: await serverReleaseNotes(query.from || clusterVersion, query.to || clusterVersion) };
    } catch {
      return { ok: true, version: clusterVersion, releases: [] };
    }
  });
}
