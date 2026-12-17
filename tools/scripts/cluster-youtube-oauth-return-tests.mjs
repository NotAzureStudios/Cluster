#!/usr/bin/env node
// Google returns to the OAuth callback from its own site, so the browser leaves out
// Cluster's strict session cookie. The callback must not depend on that cookie: the
// single-use state names who started the sign-in, and their permission is rechecked.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPublicRequest } from "../../apps/server/src/domains/access/request-policy.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const routes = read("apps/server/src/domains/youtube/youtube-routes.ts");
const server = read("apps/server/src/app/cluster-server.ts");

let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

check("The callback passes the sign-in gate without a session", () => {
  assert.equal(isPublicRequest("/api/youtube/oauth/callback", "GET"), true);
  assert.equal(isPublicRequest("/api/youtube/oauth/callback", "POST"), false);
  assert.equal(isPublicRequest("/api/youtube/connect", "POST"), false);
});
check("The callback does not read the browser session", () => {
  const callback = routes.slice(routes.indexOf('app.get("/api/youtube/oauth/callback"'), routes.indexOf('app.delete("/api/youtube/channels/:id"'));
  assert.doesNotMatch(callback, /getCurrentUser|getCurrentSession/);
  assert.match(callback, /await loadUser\(String\(state\.userId \|\| ""\)\)/);
});
check("State is single-use and expires", () => {
  assert.match(routes, /await prisma\.appSetting\.deleteMany\(\{ where: \{ key: `\$\{STATE_PREFIX\}\$\{query\.state\}` \} \}\);/);
  assert.match(routes, /if \(!state \|\| state\.expiresAt < Date\.now\(\)\) return done\("youtube_error=This\+sign-in\+link\+expired/);
});
check("The person who started it must still manage YouTube", () => {
  assert.match(routes, /authorization\.hasToolPermission\(user, user\.workspaceRole, "youtube", "manage"\)/);
  assert.match(server, /loadUser: async \(userId\) => \{[\s\S]*?decorateUserForClient\(user\)/);
});
console.log(`${count}/4 YouTube OAuth return checks passed`);
