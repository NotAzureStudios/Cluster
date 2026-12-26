// Admins can replace or remove anyone's picture and banner, and stop them changing it back.
import assert from "node:assert/strict";
const { tsImport } = await import("tsx/esm/api");
const { registerUserAvatarRoutes } = await tsImport("../../apps/server/src/domains/users/user-avatar-routes.ts", import.meta.url);

const roles = { owner: "owner", admin: "admin", member: "member" };
const users = Object.fromEntries(Object.keys(roles).map((id) => [id, { id, username: id, displayName: id, avatarUrl: "/old.png", preferences: JSON.stringify({ theme: "dark" }) }]));
const routes = new Map(), activity = [];
const add = (method) => (path, handler) => routes.set(`${method} ${path}`, handler);
const change = (id, data) => { for (const [key, value] of Object.entries(data)) if (key !== "profileRevision") users[id][key] = value; return users[id]; };
registerUserAvatarRoutes({
  app: { get: add("GET"), post: add("POST"), patch: add("PATCH"), delete: add("DELETE") },
  prisma: {
    user: {
      findUnique: async ({ where }) => users[where.id] ? { ...users[where.id] } : null, findUniqueOrThrow: async ({ where }) => ({ ...users[where.id] }),
      update: async ({ where, data }) => change(where.id, data),
      updateMany: async ({ where, data }) => users[where.id].preferences === where.preferences ? (change(where.id, data), { count: 1 }) : { count: 0 },
    },
    avatarAudit: { create: async ({ data }) => ({ id: "audit", ...data }) },
  },
  getCurrentUser: async (request) => request.as ? { ...users[request.as] } : null, getWorkspaceRole: async (id) => roles[id],
  writeUpload: async (_user, _kind, name) => ({ storedName: `stored-${name}`, detectedMime: "image/png", actualSize: 4 }),
  logActivity: async (entry) => { activity.push(entry); }, resolveAvatarStoredFile: () => "", serializeUserLite: (user) => user, normalizePersonalAccent: (value) => value,
});
const image = { originalName: "new.png", mimeType: "image/png", sizeBytes: 4, dataUrl: "data:image/png;base64,AAAA" };
async function call(route, as, userId, body) {
  const reply = { status: 200, code(status) { this.status = status; return this; }, send(value) { this.body = value; return value; }, header() { return this; } };
  const result = await routes.get(route)({ as, params: { userId }, body, query: {} }, reply);
  return { status: reply.status, body: result ?? reply.body };
}
const prefs = (id) => JSON.parse(users[id].preferences);
const admin = "/api/admin/users/:userId";

for (const [route, body] of [[`POST ${admin}/avatar`, image], [`DELETE ${admin}/avatar`], [`POST ${admin}/banner`, image], [`DELETE ${admin}/banner`], [`PATCH ${admin}/profile-card`, { bio: "x" }]]) {
  assert.equal((await call(route, null, "member", body)).status, 401, route);
  assert.equal((await call(route, "member", "admin", body)).status, 403, `${route} is for admins`);
  assert.equal((await call(route, "admin", "owner", body)).status, 403, `${route}: an owner is changed only by an owner`);
  assert.equal((await call(route, "admin", "nobody", body)).status, 404, route);
}
assert.equal(users.owner.avatarUrl, "/old.png"); assert.equal(activity.length, 0);

await call(`POST ${admin}/banner`, "admin", "member", image);
assert.deepEqual(prefs("member"), { theme: "dark", profileBanner: "/api/users/member/avatar/stored-new.png" }, "their other preferences stay");
await call(`POST ${admin}/avatar`, "admin", "member", image);
assert.equal(users.member.avatarUrl, "/api/users/member/avatar/stored-new.png");

await call(`PATCH ${admin}/profile-card`, "admin", "member", { bio: " Art ", accent: "#112233", picturesLocked: true });
assert.equal(prefs("member").profileBio, "Art"); assert.equal(users.member.personalAccentColor, "#112233");
for (const [route, body] of [["POST /api/me/avatar", image], ["POST /api/me/banner", image], ["DELETE /api/me/banner"]]) assert.equal((await call(route, "member", null, body)).body.code, "PROFILE_PICTURES_LOCKED", route);
assert.equal(prefs("member").profileBanner, "/api/users/member/avatar/stored-new.png");

await call(`DELETE ${admin}/banner`, "admin", "member"); await call(`DELETE ${admin}/avatar`, "admin", "member");
assert.equal(prefs("member").profileBanner, undefined); assert.equal(users.member.avatarUrl, null);
await call(`PATCH ${admin}/profile-card`, "admin", "member", { picturesLocked: false });
assert.equal((await call("POST /api/me/banner", "member", null, image)).status, 200);
console.log("Admin profile pictures: PASS");
