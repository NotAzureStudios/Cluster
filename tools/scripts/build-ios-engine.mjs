#!/usr/bin/env node
/* Bundles apps/ios/Engine/engine.ts, with the shared code it uses, into the one
   file the iPhone app runs. `--check` only says whether that file is up to date. */
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "../.."), shared = path.join(root, "packages/shared/src"), out = path.join(root, "apps/ios/Cluster/Resources/engine.js");
/** Only what the engine uses: the rest of the shared package would bring its validation library along. */
const PARTS = ["grid-formula", "grid-document", "grid-edits", "deck-contracts", "studio-form-templates"];

const { outputFiles } = await build({
  entryPoints: [path.join(root, "apps/ios/Engine/engine.ts")], bundle: true, write: false, format: "iife", globalName: "Engine", target: "safari17", minify: true, charset: "utf8", legalComments: "none",
  plugins: [{ name: "shared", setup(setup) {
    setup.onResolve({ filter: /^@cluster\/shared$/ }, () => ({ path: "shared", namespace: "cluster" }));
    setup.onLoad({ filter: /.*/, namespace: "cluster" }, () => ({ contents: PARTS.map((part) => `export * from "./${part}.ts";`).join("\n"), resolveDir: shared, loader: "ts" }));
    setup.onResolve({ filter: /^\.\/.*\.js$/ }, (args) => args.resolveDir === shared ? { path: path.join(shared, args.path.replace(/\.js$/, ".ts")) } : undefined);
  } }],
});
const code = outputFiles[0].text;
if (process.argv.includes("--check")) {
  if (!fs.existsSync(out) || fs.readFileSync(out, "utf8") !== code) { console.error("The iPhone app's engine is older than the code it's made from. Run: node tools/scripts/build-ios-engine.mjs"); process.exit(1); }
  console.log("The iPhone app's engine is up to date.");
} else {
  fs.writeFileSync(out, code);
  console.log(`${path.relative(root, out)}: ${Math.round(code.length / 1024)} KB`);
}
