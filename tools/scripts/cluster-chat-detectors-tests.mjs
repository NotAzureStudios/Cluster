#!/usr/bin/env node
// Chat data detectors: dates, emails, phone numbers and links in message text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const { detectData } = await tsImport("../../packages/renderer/src/core/data-detectors.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };
const now = new Date(2026, 11, 11, 16, 0); // Friday, Dec 11 2026, 4 PM
const one = (text) => detectData(text, now);
const at = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()].join("-");

check("emails and phone numbers", JSON.stringify(one("Ping +1 (555) 123-4567 or alex@studio.dev").map((item) => item.kind)) === '["phone","email"]');
check("a link keeps its address, not the full stop", one("see https://example.com/a.")[0].url === "https://example.com/a");
check("today's weekday with a time still ahead is today", at(one("Friday 6pm")[0].date) === "2026-12-11-18-0");
check("today's weekday with a time gone is next week", at(one("Friday 3pm")[0].date) === "2026-12-18-15-0");
check("tomorrow at noon", at(one("lunch tomorrow at noon")[0].date) === "2026-12-12-12-0");
check("a month and day with a time", at(one("Ship Dec 18 at 2:30pm")[0].date) === "2026-12-18-14-30" && one("Ship Dec 18 at 2:30pm")[0].hasTime);
check("a past month and day means next year", one("on Mar 3")[0].date.getFullYear() === 2027 && !one("on Mar 3")[0].hasTime);
check("\"at 3pm\" after 3pm is tomorrow", at(one("meet at 3pm")[0].date) === "2026-12-12-15-0");
check("m/d dates", at(one("due 12/24")[0].date) === "2026-12-24-0-0");
check("plain words aren't dates", !one("may be later, the sun is out").length);
check("years and short numbers aren't phone numbers", !one("build 2026 has 12 fixes").length);
check("an impossible date is ignored", !one("on 2/31").length);

const chat = readFileSync(new URL("../../packages/renderer/src/features/chat/ChatConversation.tsx", import.meta.url), "utf8");
check("chat offers calendar, contact and copy, and no calling", /Add to calendar/.test(chat) && /Save as contact/.test(chat) && !/tel:/.test(chat));
check("any emoji can be a reaction", /<EmojiPicker open anchorRef=\{moreEmoji\}/.test(chat));
const ios = readFileSync(new URL("../../apps/ios/Cluster/Features/Chat/ConversationView.swift", import.meta.url), "utf8");
check("the iPhone app does the same", /MessageDetectors\.text\(message\.body\)/.test(ios) && /Button\("Any emoji"/.test(ios) && !/tel:/.test(ios));

console.log(`\n${passed} chat detector checks passed`);
