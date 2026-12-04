import assert from "node:assert/strict";
import { parseLinkHead } from "../../apps/server/src/domains/library/library-link-head.ts";

const page = `<!doctype html><html><head>
<title>Fallback &amp; title</title>
<meta name="description" content="Plain description">
<meta property="og:title" content="Dock &quot;Night&quot; Pass">
<meta content="https://cdn.example.com/a.png" property="og:image">
<meta property="og:site_name" content="Azure Studios">
</head><body><meta property="og:title" content="not in head"></body></html>`;
const parsed = parseLinkHead(page);
assert.equal(parsed.title, 'Dock "Night" Pass');
assert.equal(parsed.description, "Plain description");
assert.equal(parsed.siteName, "Azure Studios");
assert.equal(parsed.imageRef, "https://cdn.example.com/a.png");

const bare = parseLinkHead("<html><head><title>\n  Just   a title </title></head></html>");
assert.equal(bare.title, "Just a title");
assert.equal(bare.imageRef, undefined);

const twitter = parseLinkHead(`<head><meta name="twitter:title" content="T"><meta name="twitter:image" content="/rel.jpg"><meta name="twitter:description" content="D &#39;quoted&#39;"></head>`);
assert.deepEqual([twitter.title, twitter.imageRef, twitter.description], ["T", "/rel.jpg", "D 'quoted'"]);
assert.ok(parseLinkHead("<head>" + "x".repeat(1000) + "<title>" + "t".repeat(500) + "</title></head>").title.length <= 200);
console.log("Library link head: 4 parsing checks passed");
