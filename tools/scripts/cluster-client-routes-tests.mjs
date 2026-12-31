#!/usr/bin/env node
/* Every /api/ address the web, desktop and iPhone apps call is one the server
   answers, with the same method where the call says which. */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
function files(folder, ends, skip = /(^|\/)(node_modules|dist|generated|obj|bin|Checks|ClusterTests|ClusterUITests|__tests__)(\/|$)/) {
  const found = [];
  (function read(at) {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, entry.name);
      if (skip.test(path.relative(root, file).split(path.sep).join("/"))) continue;
      if (entry.isDirectory()) read(file); else if (ends.test(entry.name)) found.push(file);
    }
  })(path.join(root, folder));
  return found;
}

const routes = [];
for (const file of files("apps/server/src", /\.ts$/)) {
  const text = fs.readFileSync(file, "utf8");
  const constants = new Map([...text.matchAll(/const (\w+) = ["`](\/api\/[^"`$]*)["`]/g)].map((match) => [match[1], match[2]]));
  const loops = [...text.matchAll(/for \(const (\w+) of \[([^\]]*)\]/g)].map((match) => [match[1], [...match[2].matchAll(/"([^"]+)"/g)].map((item) => item[1])]);
  for (const match of text.matchAll(/for \(const \[(\w+)[^\]]*\] of \[((?:\["[^\]]*\],?\s*)+)\]/g)) loops.push([match[1], [...match[2].matchAll(/\["([^"]+)"/g)].map((item) => item[1])]);
  // const at = (suffix) => `/api/things/${suffix}`; app.get(at("one"), …)
  const prefix = /const at = \(suffix: string\) => `(\/api\/[^`]*)\$\{suffix\}`/.exec(text)?.[1];
  const add = (method, address) => {
    let addresses = [address];
    for (const [name, value] of constants) addresses = addresses.map((entry) => entry.replaceAll(`\${${name}}`, value));
    for (const [name, values] of loops) addresses = addresses.flatMap((entry) => entry.includes(`\${${name}}`) ? values.map((value) => entry.replaceAll(`\${${name}}`, value)) : [entry]);
    for (const entry of addresses) routes.push({ method: method.toUpperCase(), parts: entry.split("/").map((part) => part.startsWith(":") || part.includes("${") || part === "*" ? null : part) });
  };
  for (const match of text.matchAll(/\bapp\.(get|post|put|patch|delete)(?:<[\s\S]{0,200}?>)?\(\s*(?:"(\/[^"]*)"|`([^`]*)`|at\("([^"]*)"\)|(\w+),)/g)) add(match[1], match[2] ?? match[3] ?? (match[4] === undefined ? `\${${match[5]}}` : prefix + match[4]));
  for (const match of text.matchAll(/\broute\(\s*"(get|post|put|patch|delete)",\s*"(\/[^"]*)"/g)) add(match[1], match[2]);
}
const answers = (parts, method) => routes.some((route) => route.parts.length === parts.length && (!method || route.method === method) && route.parts.every((part, index) => part === null || parts[index] === null || part === parts[index]));

const missing = [];
let checked = 0;
function check(file, text, index, raw, method) {
  let address = raw.replace(/[?#].*$/s, "").replace(/\/$/, "");
  if (!/^\/api\/[a-z]/.test(address) || address.split("/").length < 3) return;
  checked += 1;
  const parts = address.split("/").map((part) => /\u0000/.test(part) ? null : part);
  if (answers(parts, method)) return;
  // A value glued to the end can be a query: `/api/things${query}`.
  if (/\u0000$/.test(address) && !address.endsWith("/\u0000") && answers(address.replace(/\u0000$/, "").split("/").map((part) => /\u0000/.test(part) ? null : part), method)) return;
  missing.push(`${path.relative(root, file)}:${text.slice(0, index).split("\n").length} ${method || ""} ${address.replaceAll("\u0000", "…")}`);
}
for (const file of files("packages/renderer/src", /\.tsx?$/)) {
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(/\b(?:api|apiRequest|request|fetch|apiQuery|useApiQuery|mutate)(?:<(?:[^<>()]|<[^<>]*>)*>)?\(\s*(?:"(\/api\/[^"]*)"|`((?:\$\{API_URL\})?\/api\/(?:[^`$]|\$\{(?:[^{}]|\{[^{}]*\})*\})*)`)([^;]{0,160})/g)) {
    const raw = (match[1] ?? match[2].replace("${API_URL}", "").replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "\u0000"));
    const method = /^\s*,\s*\{[^;]*?\bmethod:\s*"(GET|POST|PUT|PATCH|DELETE)"/.exec(match[3])?.[1];
    check(file, text, match.index, raw, method);
  }
}
// Source control in the web app goes through a helper that adds the project.
for (const file of files("packages/renderer/src/features/source", /\.tsx?$/)) {
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(/\bsource\.(?:get(?:<(?:[^<>()]|<[^<>]*>)*>)?\(|send(?:<(?:[^<>()]|<[^<>]*>)*>)?\("(\w+)",)\s*(?:"([^"]*)"|`((?:[^`$]|\$\{(?:[^{}]|\{[^{}]*\})*\})*)`)/g)) {
    if (match[3]?.startsWith("${path}")) continue; // two parts in one variable
    check(file, text, match.index, `/api/projects/\u0000/source-control/${match[2] ?? match[3].replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "\u0000")}`, match[1] || "GET");
  }
}
for (const [folder, ends] of [["apps/ios", /\.swift$/], ["apps/desktop", /\.cs$/]]) for (const file of files(folder, ends)) {
  if (file.endsWith("DemoServer.swift")) continue;
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(/(?<!\\)"(\/api\/(?:[^"\\]|\\\((?:[^()]|\([^()]*(?:\([^()]*\)[^()]*)*\))*\))*)"/g)) {
    if (/hasPrefix|contains\(|StartsWith|EndsWith/.test(text.slice(Math.max(0, match.index - 24), match.index))) continue;
    check(file, text, match.index, match[1].replace(/\\\((?:[^()]|\([^()]*(?:\([^()]*\)[^()]*)*\))*\)/g, "\u0000").replace(/\{[^{}]*\}/g, "\u0000"));
  }
}
if (missing.length) { console.error([...new Set(missing)].join("\n")); console.error(`${missing.length} calls go to an address the server doesn't have.`); process.exit(1); }
if (checked < 1000) { console.error(`Only ${checked} calls were checked; the check no longer understands the code.`); process.exit(1); }
console.log(`${checked} calls match ${routes.length} routes.`);
