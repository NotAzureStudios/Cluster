// The Manager, its starter and the installer carry the current Cluster icon.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ICON_RESOURCES, clusterIcon, iconResource } from "./build-windows-icon-resource.mjs";
const expected = iconResource(clusterIcon());
for (const file of ICON_RESOURCES) assert.ok(readFileSync(new URL(`../../${file}`, import.meta.url)).equals(expected), `${file} is out of date: run build-windows-icon-resource.mjs`);
assert.equal(expected.readUInt16LE(0), 0x8664);
console.log("Windows icon: 4 checks passed");
