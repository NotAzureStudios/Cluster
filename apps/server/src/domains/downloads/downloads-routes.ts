import { z } from "zod";

/* Library → Downloads: the Cluster apps and plugins that go with this server.
   Desktop comes from the GitHub release that matches this server's version (the
   server only accepts clients of its own version). The Unreal plugin ships inside
   Desktop. The iPhone app is a TestFlight link an admin sets. */

const REPOSITORY = "NotAzureStudios/Cluster";
export const TESTFLIGHT_LINK = /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9]{4,32}$/;

type Deps = {
  app: any;
  authorization: { requireAdmin: (request: any, reply: any) => Promise<unknown>; identityForRequest: (request: any) => Promise<{ decorated: any }> };
  readSettings: () => Promise<Record<string, unknown>>;
  readSettingPreconditions: (keys: string[]) => Promise<Record<string, { exists: boolean; value?: unknown }>>;
  patchSettings: (patch: Record<string, unknown>, expected?: Record<string, { exists: boolean; value?: unknown }>) => Promise<unknown>;
  clusterVersion: string;
};

/** Where one Desktop version's installer and portable ZIP live. */
export function desktopDownloads(version: string, repository = REPOSITORY) {
  if (!/^[1-9][0-9]*\.[0-9]+\.[0-9]+$/.test(version)) return null;
  const base = `https://github.com/${repository}/releases/download/desktop-v${version}`;
  return {
    version,
    installerUrl: `${base}/Cluster-Desktop-Installer-${version}-windows-x64.exe`,
    portableUrl: `${base}/Cluster-Desktop-${version}-windows-x64.zip`,
    releaseUrl: `https://github.com/${repository}/releases/tag/desktop-v${version}`,
  };
}

export function registerDownloadsRoutes({ app, authorization, readSettings, readSettingPreconditions, patchSettings, clusterVersion }: Deps) {
  app.get("/api/downloads", async (request: any, reply: any) => {
    const user = (await authorization.identityForRequest(request)).decorated;
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." });
    const settings = await readSettings();
    const link = typeof settings.iosTestflightUrl === "string" && TESTFLIGHT_LINK.test(settings.iosTestflightUrl) ? settings.iosTestflightUrl : null;
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true,
      serverVersion: clusterVersion,
      desktop: desktopDownloads(clusterVersion),
      ios: { testflightUrl: link },
      canManage: Boolean(user.isAdmin),
      ...(user.isAdmin ? { expectedSettings: await readSettingPreconditions(["iosTestflightUrl"]) } : {}),
    };
  });

  app.put("/api/downloads/ios", async (request: any, reply: any) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    const body = z.object({
      testflightUrl: z.string().trim().regex(TESTFLIGHT_LINK, "Use a public TestFlight link (https://testflight.apple.com/join/…).").nullable(),
      expectedSettings: z.object({ iosTestflightUrl: z.object({ exists: z.boolean(), value: z.unknown().optional() }).strict() }).strict(),
    }).strict().parse(request.body || {});
    try {
      await patchSettings({ iosTestflightUrl: body.testflightUrl }, body.expectedSettings);
    } catch (error) {
      if ((error as any)?.code === "STUDIO_SETTINGS_CONFLICT") return reply.code(409).send({ ok: false, code: "DOWNLOADS_CONFLICT", error: "Someone else changed this link. Reload and try again." });
      throw error;
    }
    return { ok: true, testflightUrl: body.testflightUrl };
  });
}
