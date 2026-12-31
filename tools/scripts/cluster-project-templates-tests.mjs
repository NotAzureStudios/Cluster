// Project types as templates: what a type gives a project, what a lead changes on top, steps,
// reviews, scenes and scripts. Runs the real shared, server and editor code.
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const out = mkdtempSync(path.join(root, "packages/renderer/node_modules", ".cluster-templates-"));
async function load(entry) {
  const built = buildSync({ entryPoints: [path.join(root, entry)], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent", packages: "external", alias: { "@cluster/shared": path.join(root, "packages/shared/src/index.ts") } });
  const file = path.join(out, `${path.basename(entry)}.mjs`);
  writeFileSync(file, built.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}
let n = 0;
const check = (label, fn) => { fn(); n += 1; console.log("PASS", label); };
try {
  const shared = await load("packages/shared/src/project-types.ts"), shape = await load("apps/server/src/domains/projects/project-shape.ts"), story = await load("apps/server/src/domains/projects/story-routes.ts"), start = await load("apps/server/src/domains/projects/project-provisioning.ts"), writing = await load("packages/renderer/src/features/notes/note-writing.ts");
  const type = (id) => shared.CLUSTER_PROJECT_TYPE_TEMPLATES.find((item) => item.id === id);

  check("the starter types", () => assert.deepEqual(shared.CLUSTER_PROJECT_TYPE_TEMPLATES.map((item) => item.label), ["General", "YouTube video", "Game", "Mod or map", "Art", "Software"]));
  check("every review a starter asks for is in one of its steps and modules", () => {
    for (const item of shared.CLUSTER_PROJECT_TYPE_TEMPLATES) for (const review of item.reviews) {
      assert.ok(item.steps.some((step) => step.key === review.step), `${item.id}/${review.key} step`);
      const needs = shared.CLUSTER_REVIEW_SUBJECTS.find((entry) => entry.id === review.subject)?.module;
      assert.ok(!needs || item.modules.includes(needs), `${item.id}/${review.key} module`);
    }
  });
  check("a project follows its type until its lead changes something", () => {
    const video = type("video"), plain = shared.clusterProjectShape(video, {});
    assert.deepEqual(plain.modules, video.modules);
    const own = shared.clusterProjectShape(video, { modules: { story: true, channel: false } });
    assert.ok(own.modules.includes("story") && !own.modules.includes("channel"));
    const changed = shared.clusterProjectShape({ ...video, modules: [...video.modules, "qa"], steps: [...video.steps, { key: "upload", label: "Upload" }] }, { modules: { story: true, channel: false } });
    assert.ok(changed.modules.includes("qa") && changed.modules.includes("story") && !changed.modules.includes("channel"));
    assert.ok(changed.steps.some((step) => step.key === "upload"), "a new step on the type shows up in the project");
    assert.deepEqual(shared.clusterProjectShape(video, { steps: [{ key: "a", label: "A" }] }).steps.map((step) => step.key), ["a"], "steps a lead wrote stay theirs");
  });
  check("moving to a step ticks what's before it and unticks the rest", () => {
    const project = { projectType: "video", setup: "{}" }, video = shape.projectShape(project, undefined), keys = video.steps.map((step) => step.key);
    assert.deepEqual(shape.moveChanges(video, keys[2]), Object.fromEntries(keys.map((key, index) => [key, index < 2])));
    assert.ok(Object.values(shape.moveChanges(video, null)).every(Boolean));
    assert.throws(() => shape.moveChanges(video, "nope"));
    assert.equal(shape.stepProgress(video, { [keys[0]]: "2026-12-01T00:00:00.000Z" }).current, keys[1]);
    assert.equal(shape.stepProgress(video, Object.fromEntries(keys.map((key) => [key, "2026-12-01T00:00:00.000Z"]))).current, null);
  });
  check("the type decides what a new project is made with, unless the request says otherwise", () => {
    assert.deepEqual(start.projectStartChoices({}, { ...type("video"), modules: ["script"] }), { createDefaultBoard: false, boardName: type("video").starterBoardName, createWhiteboard: type("video").starterWhiteboard, createLibraryFolder: true });
    assert.equal(start.projectStartChoices({ createDefaultBoard: false }, type("game")).createDefaultBoard, false);
  });
  check("who's in a scene and how much they say comes from its text", () => {
    const cast = [{ id: "mara", name: "Mara", aliases: ["Mars"] }, { id: "theo", name: "Theo", aliases: [] }, { id: "cap", name: "The Captain", aliases: ["Captain"] }];
    const found = story.storyMentions("Dawn. Theodore waves.\n\nMara: Come on.\n\n**MARS** (quietly): Theo?\n\nThe Captain (radio): Anyone?", cast);
    assert.deepEqual(new Set(found.ids), new Set(["mara", "theo", "cap"]));
    assert.deepEqual(found.lines, { mara: 2, cap: 1 });
    assert.deepEqual(story.storyMentions("Theodore waves.", cast).ids, []);
    assert.deepEqual(story.storyMentions("", cast), { ids: [], lines: {} });
  });
  check("only what's said counts toward a script's length", () => assert.equal(story.spokenText("## Hook\n\nHello there\n\n> A wide shot\n\n![x](y)").trim(), "Hello there"));
  check("a line of dialogue is a known name, or one in capitals", () => {
    const of = new Map([["mara", { id: "mara", name: "Mara" }]]);
    assert.equal(writing.cueOf("Mara: Hi", of)?.entry.id, "mara");
    assert.equal(writing.cueOf("Mara (off screen): Hi", of)?.to, "Mara (off screen):".length);
    assert.equal(writing.cueOf("GUARD: Halt", of)?.name, "GUARD");
    assert.equal(writing.cueOf("Note: check this", of), null);
    assert.equal(writing.cueOf("https://example.com", of), null);
    assert.equal(writing.runtimeLabel(150), "1:00");
  });

  const setup = read("apps/server/src/domains/projects/project-setup-routes.ts"), storyRoutes = read("apps/server/src/domains/projects/story-routes.ts"), live = read("apps/server/src/domains/library/note-live-routes.ts"), migration = read("apps/server/prisma/migrations/20261230230000_project_templates/migration.sql");
  check("changing types needs an admin, and never undoes someone else's change", () => {
    for (const route of ['app.put("/api/admin/project-types', 'app.delete("/api/admin/project-types', 'app.post("/api/admin/project-types']) assert.match(setup.slice(setup.indexOf(route), setup.indexOf(route) + 260), /requireAdminUserForRequest/, route);
    assert.match(setup, /STUDIO_SETTINGS_CONFLICT/);
  });
  check("every scene, script and character change checks the project first", () => {
    for (const block of storyRoutes.split(/\n  app\./).slice(1)) assert.match(block.slice(0, 700), /projectFor\(|scriptFor\(|chapterFor\(|entryFor\(|linkOwner\(/, block.slice(0, 80));
  });
  check("a locked script takes no edits", () => assert.match(live, /NOTE_LOCKED/));
  check("studios keep their own types and get the starters", () => {
    assert.match(migration, /UPDATE "Project" SET "stepsDone" = plan\."steps"/);
    assert.match(migration, /entry - 'source'/);
    const list = shared.resolveClusterProjectTypes([{ id: "general", label: "Studio work", boardColumns: ["A"] }, { id: "shorts", label: "Shorts", boardColumns: ["Cut"] }]);
    assert.equal(list.length, shared.CLUSTER_PROJECT_TYPE_TEMPLATES.length + 1);
    assert.equal(list.find((item) => item.id === "general").label, "Studio work");
  });
  console.log(`Project templates: ${n}/${n} passed`);
} finally { rmSync(out, { recursive: true, force: true }); }
