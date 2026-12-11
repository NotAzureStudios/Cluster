/**
 * The studio's own logo, for pages that show it beside Cluster's: sign-in,
 * the portal and the iPhone app. Only an uploaded logo or an https address
 * is passed on.
 */
export function studioLogoUrl(settings: Record<string, unknown>): string | null {
  const value = String(settings.organizationLogoUrl || "").trim();
  if (/^\/api\/branding\/[A-Za-z0-9._%-]+$/.test(value)) return value;
  try { return new URL(value).protocol === "https:" ? value : null; } catch { return null; }
}
