#!/usr/bin/env node
// The studio's logo sits beside Cluster's on sign-in, the sidebar, the portal
// and the iPhone app; it never replaces it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const { studioLogoUrl } = await tsImport("../../apps/server/src/core/studio-branding.ts", import.meta.url);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("an uploaded logo is passed on", studioLogoUrl({ organizationLogoUrl: "/api/branding/logo-1.png" }) === "/api/branding/logo-1.png");
check("an https logo is passed on", studioLogoUrl({ organizationLogoUrl: "https://cdn.example.com/a.png" }) === "https://cdn.example.com/a.png");
check("other addresses are dropped", [undefined, "", "http://x.example/a.png", "javascript:alert(1)", "/api/me"].every((value) => studioLogoUrl({ organizationLogoUrl: value }) === null));

const mark = read("../../packages/renderer/src/components/ClusterStudioMark.tsx");
check("the mark always shows Cluster's logo", /src="\/cluster-logo\.png"/.test(mark) && /cl-studio-mark__studio/.test(mark));
const sidebar = read("../../packages/renderer/src/features/application/modules/ApplicationSidebar.tsx");
check("the sidebar no longer swaps Cluster's logo for the studio's", /<ClusterStudioMark/.test(sidebar) && !/organizationLogoUrl \?/.test(sidebar));
check("sign-in gets the studio logo before anyone signs in", /studioLogoUrl: studioLogoUrl\(settings\)/.test(read("../../apps/server/src/app/server-services-request-domain.ts"))
  && /studioLogoUrl=\{setupStatus\?\.studioLogoUrl\}/.test(read("../../packages/renderer/src/features/application/ClusterApplication.tsx")));
check("the portal shows both", /studioLogoUrl: studioLogoUrl\(settings\)/.test(read("../../apps/server/src/domains/portal/portal-routes.ts"))
  && ["PortalApp", "ClientPortal", "player/PlayerPortal"].every((name) => /<ClusterStudioMark/.test(read(`../../packages/renderer/src/features/portal/${name}.tsx`))));
check("the iPhone app shows both", /StudioMark\(height: 84\)/.test(read("../../apps/ios/Cluster/Features/Auth/AuthViews.swift"))
  && /StudioMark\(height: 22\)/.test(read("../../apps/ios/Cluster/Features/Home/HomeView.swift")));

// favicon.ico: the 256px PNG frame keeps its alpha channel (colour type 6).
const ico = readFileSync(new URL("../../apps/web/public/favicon.ico", import.meta.url));
const count = ico.readUInt16LE(4);
const frames = Array.from({ length: count }, (_, index) => ({ size: ico[6 + index * 16] || 256, offset: ico.readUInt32LE(6 + index * 16 + 12) }));
const big = frames.find((frame) => frame.size === 256);
check("the favicon is transparent", big && ico.subarray(big.offset + 1, big.offset + 4).toString() === "PNG" && ico[big.offset + 25] === 6);

console.log(`\n${passed} studio branding checks passed`);
