// The form builder: moving, adding and naming questions, "only ask if", templates and the application switch.
import assert from "node:assert/strict";
const { tsImport } = await import("tsx/esm/api");
const load = (file) => tsImport(`../../${file}`, import.meta.url);
const f = await load("packages/renderer/src/features/forms/form-fields.ts");
const { studioFormSchemaDefinitionSchema: schema } = await load("packages/shared/src/studio-systems-contracts.ts");
const { STUDIO_FORM_TEMPLATES } = await load("packages/shared/src/studio-form-templates.ts");
const field = (id, extra = {}) => ({ id, label: id, description: "", type: "short_text", required: false, options: [], visibleWhen: null, ...extra });
const ids = (fields) => fields.map((item) => item.id).join("");
const abc = [field("a"), field("b"), field("c")];

assert.deepEqual([[0, "bac"], [1, "abc"], [2, "abc"], [3, "acb"]].map(([gap]) => ids(f.moveField(abc, "b", gap))), ["bac", "abc", "abc", "acb"]);
assert.equal(ids(f.moveField(abc, "a", 3)), "bca");
assert.equal(ids(f.insertFields(abc, 1, [field("x")])), "axbc");

// New questions get lasting names; saved ones keep theirs, however they're worded now.
const why = f.fieldFrom({ label: "Why us?", type: "long_text" }), again = f.fieldFrom({ label: "Why us?", type: "short_text" }), empty = f.fieldFrom({ label: "", type: "date" });
const done = f.finishFields([field("why_us", { label: "Renamed" }), why, again, empty]);
assert.deepEqual(done.map((item) => item.id), ["why_us", "why_us_2", "why_us_3", "question_4"]);
assert.deepEqual(f.finishFields(done).map((item) => item.id), done.map((item) => item.id), "saving twice changes nothing");

// "Only ask if" follows its question through renames, and goes when it can't come true.
const role = { ...f.fieldFrom({ label: "Role", type: "radio", options: ["Art", "Code"] }) }, work = { ...f.fieldFrom({ label: "Art link", type: "url" }), visibleWhen: { fieldId: role.id, equals: "Art" } };
let pair = f.renameOption([role, work], role.id, 0, "Artist");
assert.equal(pair[1].visibleWhen.equals, "Artist");
assert.deepEqual(f.finishFields(pair)[1].visibleWhen, { fieldId: "role", equals: "Artist" });
assert.ok(schema.safeParse({ fields: f.finishFields(pair) }).success);
assert.equal(f.asksTooEarly(pair, 1), false); assert.equal(f.asksTooEarly([pair[1], pair[0]], 0), true);
assert.equal(f.settle([pair[1]])[0].visibleWhen, null, "its question was deleted");
assert.equal(f.settle([{ ...pair[0], options: ["Code"] }, pair[1]])[1].visibleWhen, null, "that answer was removed");

// Everything on offer makes a form the server accepts.
assert.ok(schema.safeParse({ fields: f.finishFields(f.READY_QUESTIONS.map(f.fieldFrom)) }).success);
assert.equal(new Set(STUDIO_FORM_TEMPLATES.map((item) => item.key)).size, STUDIO_FORM_TEMPLATES.length);
for (const template of STUDIO_FORM_TEMPLATES) {
  const result = schema.safeParse({ fields: f.finishFields(f.fieldsFrom(template.fields)) });
  assert.ok(result.success, `${template.key}: ${result.error?.issues[0]?.message}`);
}
console.log("Form builder tests: PASS");
