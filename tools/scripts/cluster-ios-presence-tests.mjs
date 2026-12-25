import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const model = read("apps/ios/Cluster/Core/AppModel.swift");
const app = read("apps/ios/Cluster/ClusterApp.swift");
const people = read("apps/ios/Cluster/Features/People/PeopleViews.swift");

// The dot shows whether someone is connected, which only the server's heartbeat answer knows.
assert.match(model, /"POST", "\/api\/me\/heartbeat"/, "the iPhone app sends heartbeats");
assert.match(model, /timeIntervalSince\(presenceAt\) <= 150/, "a stale presence answer reads as offline");
assert.match(app, /\.task \{ model\.startSession\(\) \}/, "a session starts when signed in");
assert.match(model, /func startSession\(\)[\s\S]{0,400}self\.keepPresence\(\)/, "heartbeats run while signed in");
assert.match(app, /phase == \.active \{[^}]*model\.heartbeat\(\)/, "returning to the app sends a heartbeat right away");
assert.match(people, /presenceColor\(model\.presence\(of: person\.id\)\)/, "the people list colours dots from presence");
assert.doesNotMatch(people, /statusColor\(person\.status\)/, "a chosen status alone never makes someone look online");

console.log("ios presence: 6 checks passed");
