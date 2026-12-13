// Portal applications: an admin picks which forms are offered, and each one
// shows as its own bar under the player portal's request box.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const routes = read("apps/server/src/domains/portal/portal-routes.ts");
const cover = read("apps/server/src/domains/studio-systems/studio-workflow-routes.ts");
const portal = read("packages/renderer/src/features/portal/PlayerPortal.tsx");
const settings = read("packages/renderer/src/features/portal/PortalSettingsPanel.tsx");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const put = routes.slice(routes.indexOf('app.put("/api/admin/portal/applications"'), routes.indexOf("// Contractor home"));
check("only admins read or change portal applications", /app\.get\("\/api\/admin\/portal\/applications"[\s\S]{0,120}requireAdmin/.test(routes) && /requireAdmin/.test(put));
check("a form must be published to be offered", put.includes("FORM_NOT_PUBLISHED"));
check("offering a form makes it an application form", /purpose !== "application"\) await tx\.studioForm\.update\(\{ where: \{ id: form\.id \}, data: \{ purpose: "application" \} \}\)/.test(put));
check("the switch lives on the published version, opened to responses when offered", /publicApplication: on, \.\.\.\(on \? \{ acceptingResponses: true \} : \{\}\)/.test(put));
check("changes are written together", put.includes("prisma.$transaction"));
check("the public list uses the same three conditions", /purpose: "application", status: "active"/.test(cover) && /publicApplication !== true \|\| formSettings\.acceptingResponses === false/.test(cover));
check("selection mirrors what the public list shows", /selected: form\.purpose === "application" && Boolean\(version\) && settings\.publicApplication === true && settings\.acceptingResponses !== false/.test(routes));

const composer = portal.indexOf('<div id="pp-composer">');
const bars = portal.indexOf('<nav className="pp__apps" aria-label="Applications">');
check("each application is its own bar right under the request box", composer > 0 && bars > composer && bars < portal.indexOf("{shownProjects.length ? <section"));
check("a bar opens that application", /go\(\{ name: "apply", key: item\.key \}\)/.test(portal) && /useState\(initialKey\)/.test(portal));
check("the old catch-all bar is gone", !portal.includes("Apply to join the team"));
check("consent sits above the submit button", /beforeSubmit=\{<label className="pp__consent">/.test(portal));
check("the picker lives in the player portal settings", /site\.key === "player" \? <PortalApplicationsPicker \/>/.test(settings));

console.log(`Portal applications: ${passed}/${passed} passed`);
