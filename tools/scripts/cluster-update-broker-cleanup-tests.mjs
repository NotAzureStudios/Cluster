// A successful broker-run install must end as "installed". The worker removes
// its own claim after committing, so the broker's cleanup has to accept a
// claim (or dispatch record) that is already gone instead of reporting
// "The update could not start" and leaving the dispatch record behind.
import assert from "node:assert/strict";
import fs from "node:fs";

const broker = fs.readFileSync(new URL("../../apps/server-launcher-go/server_update_broker_windows.go", import.meta.url), "utf8");
const worker = fs.readFileSync(new URL("../../apps/server-launcher-go/server_update_worker_windows.go", import.meta.url), "utf8");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const success = broker.slice(broker.indexOf("broker worker exited successfully but installed release differs"));
const cleanup = success.slice(0, success.indexOf("_ = os.Remove(worker)"));
check("the worker clears its own claim after committing", /_=os\.Remove\(claimed\.ClaimPath\)\n\s*if err:=pruneUpdateHistory/.test(worker));
check("broker cleanup covers the claim and the dispatch record", cleanup.includes('nativeBrokerServerUpdateRequestPath(root) + ".claimed"') && cleanup.includes("updateBrokerDispatchPath(root)"));
check("an already-removed file is not a failure", /if err := os\.Remove\(path\); err != nil && !errors\.Is\(err, os\.ErrNotExist\) \{ return err \}/.test(cleanup));
check("no bare remove can fail the finished install", !/os\.Remove\([^)]*\); err != nil \{ return err \}/.test(cleanup));

console.log(`Update broker cleanup: ${passed}/${passed} passed`);
