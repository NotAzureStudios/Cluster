#!/usr/bin/env node
/* Every database call written out in the server names tables, fields and
   relations that exist. Most of that code takes `prisma: any`, so a field that
   was dropped from the schema only showed up as a crash when somebody got there. */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "../.."), source = path.join(root, "apps/server/src");
const models = new Map(), enums = new Set();
const schema = fs.readFileSync(path.join(root, "apps/server/prisma/schema.prisma"), "utf8");
for (const match of schema.matchAll(/^enum (\w+)/gm)) enums.add(match[1]);
for (const match of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
  const fields = new Map(), compound = new Map();
  for (const line of match[2].split("\n")) {
    const field = /^\s+(\w+)\s+(\w+)(\[\])?(\?)?/.exec(line);
    if (field) fields.set(field[1], { type: field[2], list: Boolean(field[3]) });
    const key = /^\s+@@(?:unique|id)\(\[([^\]]+)\](?:.*?name:\s*"(\w+)")?/.exec(line);
    if (key) { const parts = key[1].split(",").map((part) => part.trim().replace(/\(.*$/, "")); compound.set(key[2] || parts.join("_"), parts); }
  }
  models.set(match[1], { fields, compound });
}
const byClient = new Map([...models.keys()].map((name) => [name[0].toLowerCase() + name.slice(1), name]));
const OPERATIONS = new Set(["findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany", "count", "aggregate", "groupBy"]);
const NESTED_WRITES = new Set(["create", "createMany", "connect", "connectOrCreate", "disconnect", "set", "update", "updateMany", "upsert", "delete", "deleteMany"]);
const problems = [];
let checked = 0;

const nameOf = (property) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : null;
const isRelation = (field) => models.has(field.type);
/** The object literals an expression can turn into: both sides of `a ? b : c`, `a && b`, spreads. */
function literals(node) {
  if (!node) return [];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression?.(node)) return literals(node.expression);
  if (ts.isObjectLiteralExpression(node)) return [node];
  if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return [...literals(node.left), ...literals(node.right)];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => literals(ts.isSpreadElement(element) ? element.expression : element));
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["map", "flatMap"].includes(node.expression.name.text)) {
    const made = node.arguments[0];
    if (made && ts.isArrowFunction(made) && !ts.isBlock(made.body)) return literals(made.body);
  }
  return [];
}
function each(node, visit) {
  for (const object of literals(node)) for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) { each(property.expression, visit); continue; }
    const name = nameOf(property);
    if (name) visit(name, ts.isPropertyAssignment(property) ? property.initializer : null, property);
  }
}
function walker(file, tree) {
  const wrong = (node, model, what, name) => { const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree)); problems.push(`${path.relative(root, file)}:${line + 1} ${model} has no ${what} "${name}"`); };
  const field = (model, name, node, what = "field") => { checked += 1; const found = models.get(model).fields.get(name); if (!found) wrong(node, model, what, name); return found; };
  function where(model, node) {
    each(node, (name, value, property) => {
      if (["AND", "OR", "NOT"].includes(name)) return where(model, value);
      if (models.get(model).compound.has(name)) return each(value, (part, _v, at) => { if (!models.get(model).compound.get(name).includes(part)) wrong(at, model, `key part of ${name}`, part); });
      const found = field(model, name, property);
      if (!found || !isRelation(found)) return;
      let direct = false;
      each(value, (inner, filter, at) => {
        if (["is", "isNot", "some", "none", "every"].includes(inner)) where(found.type, filter);
        else if (found.list) wrong(at, found.type, "list filter", inner);
        else direct = true;
      });
      if (direct) where(found.type, value);
    });
  }
  function select(model, node, counting = false) {
    each(node, (name, value, property) => {
      if (name === "_count") return each(value, (key, inner) => { if (key === "select") each(inner, (relation, _v, at) => { field(model, relation, at, "relation"); }); });
      const found = field(model, name, property);
      if (found && isRelation(found)) query(found.type, value);
      else if (found && counting) wrong(property, model, "relation", name);
    });
  }
  function order(model, node) {
    each(node, (name, value, property) => {
      if (["_count", "_max", "_min", "_sum", "_avg"].includes(name)) return;
      const found = field(model, name, property);
      if (found && isRelation(found) && !found.list) order(found.type, value);
    });
  }
  function data(model, node) {
    each(node, (name, value, property) => {
      const found = field(model, name, property);
      if (!found || !isRelation(found)) return;
      each(value, (operation, inner, at) => {
        if (!NESTED_WRITES.has(operation)) return wrong(at, model, `write on ${name} called`, operation);
        if (operation === "create") data(found.type, inner);
        else if (["connect", "disconnect", "set", "delete", "deleteMany"].includes(operation)) where(found.type, inner);
        else each(inner, (key, part) => { if (["create", "update", "data"].includes(key)) data(found.type, part); if (key === "where") where(found.type, part); });
      });
    });
  }
  function query(model, node) {
    each(node, (name, value) => {
      if (["where", "cursor", "having"].includes(name)) { if (name !== "having") where(model, value); }
      else if (name === "select") select(model, value);
      else if (name === "include") select(model, value, true);
      else if (name === "orderBy") order(model, value);
      else if (["data", "create", "update"].includes(name)) data(model, value);
      else if (["by", "distinct"].includes(name)) for (const item of value && ts.isArrayLiteralExpression(value) ? value.elements : value ? [value] : []) { if (ts.isStringLiteral(item)) field(model, item.text, item); }
      else if (["_count", "_sum", "_avg", "_min", "_max"].includes(name)) each(value, (key, _v, at) => { if (key !== "_all") field(model, key, at); });
    });
  }
  (function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && OPERATIONS.has(node.expression.name.text)) {
      let table = node.expression.expression;
      while (ts.isNonNullExpression(table) || ts.isParenthesizedExpression(table) || ts.isAsExpression(table)) table = table.expression;
      if (ts.isPropertyAccessExpression(table)) {
        const model = byClient.get(table.name.text), owner = table.expression.getText(tree);
        if (model) {
          if (/count$/.test(node.expression.name.text)) each(node.arguments[0], (name, value) => { if (name === "where") where(model, value); });
          else query(model, node.arguments[0]);
        } else if (/^\(?(this\.)?(deps\.)?(prisma|tx|db)( as any\))?$/.test(owner)) wrong(node, "The database", "table", table.name.text);
      }
    }
    ts.forEachChild(node, visit);
  })(tree);
}
(function read(folder) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "generated") read(file); }
    else if (entry.name.endsWith(".ts")) walker(file, ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  }
})(source);

if (problems.length) { console.error([...new Set(problems)].join("\n")); console.error(`${problems.length} database calls name something the schema doesn't have.`); process.exit(1); }
if (checked < 5000) { console.error(`Only ${checked} names were checked; the check no longer understands the code.`); process.exit(1); }
console.log(`${checked} names in database calls match the schema.`);
