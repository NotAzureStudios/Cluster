#!/usr/bin/env node
/* Every field the web and iPhone apps write into a request is one its route takes. The
   server drops fields it doesn't know, so a wrong name looks saved and isn't. */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "../.."), renderer = path.join(root, "packages/renderer/src");
function files(folder, ends, found = []) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) { if (!["node_modules", "dist", "generated"].includes(entry.name)) files(file, ends, found); }
    else if (ends.test(entry.name)) found.push(file);
  }
  return found;
}
const parse = (file) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const walk = (node, visit) => { visit(node); ts.forEachChild(node, (child) => walk(child, visit)); };
const nameOf = (property) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : null;

const server = [...files(path.join(root, "apps/server/src"), /\.ts$/), ...files(path.join(root, "packages/shared/src"), /\.ts$/)].map(parse);
const constants = new Map();
for (const tree of server) walk(tree, (node) => {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, [...(constants.get(node.name.text) || []), { tree, value: node.initializer }]);
});
const constant = (name, tree) => { const all = constants.get(name) || []; return all.find((entry) => entry.tree === tree) || (all.length === 1 ? all[0] : null); };

/* What a zod schema takes: its field names, and whether it lets others through. */
const join = (...shapes) => shapes.every(Boolean) ? { keys: new Set(shapes.flatMap((shape) => [...shape.keys])), open: shapes.some((shape) => shape.open) } : null;
const SAME = new Set(["strict", "partial", "refine", "superRefine", "optional", "nullable", "default", "required", "strip", "describe", "catch", "transform"]);
function fields(object, tree, depth) {
  if (!object || !ts.isObjectLiteralExpression(object)) return { keys: new Set(), open: true };
  let shape = { keys: new Set(), open: false };
  for (const property of object.properties) {
    const name = nameOf(property);
    if (name) { shape.keys.add(name); continue; }
    const from = ts.isSpreadAssignment(property) ? property.expression : null, named = from && ts.isIdentifier(from) ? constant(from.text, tree) : null;
    const spread = named ? fields(named.value, named.tree, depth + 1) : from && ts.isPropertyAccessExpression(from) && from.name.text === "shape" ? schema(from.expression, tree, depth + 1) : null;
    shape = join(shape, spread || { keys: new Set(), open: true });
  }
  return shape;
}
function schema(node, tree, depth = 0) {
  if (!node || depth > 12) return null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return schema(node.expression, tree, depth + 1);
  if (ts.isIdentifier(node)) { const found = constant(node.text, tree); return found && schema(found.value, found.tree, depth + 1); }
  if (!ts.isCallExpression(node)) return null;
  const [first, second] = node.arguments, called = node.expression;
  if (ts.isIdentifier(called)) return schema(first, tree, depth + 1); // patchOf(schema)
  if (!ts.isPropertyAccessExpression(called)) return null;
  const method = called.name.text;
  if (called.expression.getText(tree) === "z") {
    if (method === "object") return fields(first, tree, depth);
    if (method === "record") return { keys: new Set(), open: true };
    const choices = method === "union" ? first : method === "discriminatedUnion" ? second : null;
    if (choices && ts.isArrayLiteralExpression(choices)) return join(...choices.elements.map((choice) => schema(choice, tree, depth + 1)));
    return method === "preprocess" ? schema(second, tree, depth + 1) : null;
  }
  const base = schema(called.expression, tree, depth + 1);
  if (!base) return null;
  if (method === "extend") return join(base, fields(first, tree, depth));
  if (method === "merge" || method === "and") return join(base, schema(first, tree, depth + 1));
  if (method === "omit" || method === "pick") { const listed = fields(first, tree, depth).keys; return { keys: new Set([...base.keys].filter((key) => listed.has(key) === (method === "pick"))), open: base.open }; }
  if (method === "passthrough" || method === "catchall") return { ...base, open: true };
  return SAME.has(method) ? base : null;
}

const parts = (address) => address.split("/").map((part) => /^:|\$\{|\u0000/.test(part) ? null : part);
const routes = [];
for (const tree of server) {
  const prefix = /const at = \(suffix: string\) => `(\/api\/[^`]*)\$\{suffix\}`/.exec(tree.text)?.[1];
  walk(tree, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.expression.getText(tree) !== "app" || !["post", "put", "patch", "delete"].includes(node.expression.name.text)) return;
    const [at] = node.arguments, handler = node.arguments.at(-1);
    const address = ts.isStringLiteralLike(at) ? at.text : ts.isTemplateExpression(at) ? at.getText(tree).slice(1, -1) : ts.isCallExpression(at) && prefix && ts.isStringLiteralLike(at.arguments[0]) ? prefix + at.arguments[0].text : null;
    if (!address) return;
    const shapes = [];
    let elsewhere = !ts.isArrowFunction(handler);
    walk(handler, (inner) => {
      if (!ts.isPropertyAccessExpression(inner) || inner.name.text !== "body" || !/^(request|req)$/.test(inner.expression.getText(tree))) return;
      let outer = inner.parent;
      while (ts.isBinaryExpression(outer) || ts.isParenthesizedExpression(outer) || ts.isAsExpression(outer)) outer = outer.parent;
      if (ts.isCallExpression(outer) && ts.isPropertyAccessExpression(outer.expression) && /^(parse|safeParse)$/.test(outer.expression.name.text)) shapes.push(schema(outer.expression.expression, tree)); else elsewhere = true;
    });
    routes.push({ method: node.expression.name.text.toUpperCase(), parts: parts(address), takes: !elsewhere && shapes.length ? join(...shapes) : null });
  });
}

const problems = [];
let checked = 0;
/** The names in one request that none of its routes take. */
function ignored(method, address, names) {
  const called = parts(address.replace(/\?.*$/s, "")), found = routes.filter((route) => route.method === method && route.parts.length === called.length && route.parts.every((part, index) => part === null || called[index] === null || part === called[index]));
  const exact = found.filter((route) => route.parts.every((part, index) => (part === null) === (called[index] === null))), answers = exact.length ? exact : found;
  if (!answers.length || !answers.every((route) => route.takes && !route.takes.open)) return new Set();
  checked += 1;
  return new Set(names.filter((name) => !answers.some((route) => route.takes.keys.has(name))));
}
const report = (file, line, name, method, address) => problems.push(`${path.relative(root, file)}:${line} sends "${name}", which ${method} ${address.replaceAll("\u0000", "…")} ignores`);
for (const file of files(renderer, /\.tsx?$/)) {
  const tree = parse(file);
  walk(tree, (node) => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2 || !ts.isObjectLiteralExpression(node.arguments[1])) return;
    const [at, options] = node.arguments, given = (name) => options.properties.find((property) => ts.isPropertyAssignment(property) && nameOf(property) === name)?.initializer;
    const address = (ts.isStringLiteralLike(at) ? at.text : ts.isTemplateExpression(at) ? at.head.text + at.templateSpans.map((span) => `\u0000${span.literal.text}`).join("") : "").replace(/\?.*$/s, "");
    const method = given("method"), body = given("body");
    if (!address.startsWith("/api/") || !method || !ts.isStringLiteralLike(method) || !body || !ts.isCallExpression(body) || body.expression.getText(tree) !== "JSON.stringify" || !body.arguments[0] || !ts.isObjectLiteralExpression(body.arguments[0])) return;
    const properties = body.arguments[0].properties, lost = ignored(method.text, address, properties.map(nameOf).filter(Boolean));
    for (const property of properties) if (lost.has(nameOf(property))) report(file, tree.getLineAndCharacterOfPosition(property.getStart(tree)).line + 1, nameOf(property), method.text, address);
  });
}
/** The names at the top level of a Swift dictionary that starts at `[`. */
function dictionary(text, start) {
  const names = [];
  let depth = 0;
  for (let at = start; at < text.length; at += 1) {
    if (text[at] === '"') {
      const from = at + 1;
      for (at = from; text[at] !== '"'; at += 1) if (text[at] === "\\") { at += 1; if (text[at] === "(") { let open = 1; while (open) { at += 1; if (text[at] === "(") open += 1; if (text[at] === ")") open -= 1; } } }
      if (depth === 1 && /[[,]\s*$/.test(text.slice(start, from - 1)) && /^\s*:/.test(text.slice(at + 1, at + 4))) names.push(text.slice(from, at));
    } else if ("[({".includes(text[at])) depth += 1;
    else if ("])}".includes(text[at]) && (depth -= 1) === 0) return names;
  }
  return names;
}
for (const file of files(path.join(root, "apps/ios/Cluster"), /\.swift$/)) {
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(/"(POST|PUT|PATCH|DELETE)",\s*"(\/api\/(?:[^"\\]|\\\((?:[^()]|\([^()]*(?:\([^()]*\)[^()]*)*\))*\))*)",\s*(?=\[)/g)) {
    const address = match[2].replace(/\\\((?:[^()]|\([^()]*(?:\([^()]*\)[^()]*)*\))*\)/g, "\u0000");
    for (const name of ignored(match[1], address, dictionary(text, match.index + match[0].length))) report(file, text.slice(0, match.index).split("\n").length, name, match[1], address);
  }
}
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
if (checked < 350) { console.error(`Only ${checked} requests were checked; the check no longer understands the code.`); process.exit(1); }
console.log(`${checked} requests send only fields their route takes.`);
