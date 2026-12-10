// One icon format across Cluster (folders, projects, departments, group chats):
// "icon:tabler:<name>" or "icon:simple-icons:<brand>", drawn by the client from
// its bundled library, plus the studio's own Git mark. Uploaded project icons
// ("asset:…") are checked where they're stored.
const LIBRARY_ICON = /^icon:(?:tabler|simple-icons):[a-z0-9-]{1,80}$/;
export const STUDIO_BRAND_ICONS = ["brand:as-git"] as const;

export function isResourceIconId(value: unknown): value is string {
  return typeof value === "string" && ((STUDIO_BRAND_ICONS as readonly string[]).includes(value) || LIBRARY_ICON.test(value));
}
