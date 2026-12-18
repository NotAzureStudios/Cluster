#!/usr/bin/env node
// People show their picture, not a letter: every spot that shows a person goes
// through PersonPicture / PersonAvatar (or PresenceAvatar), which fall back to the
// first letter only when the person has no picture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

const people = read("packages/renderer/src/components/PersonAvatar.tsx");
check("The shared picture looks people up by id and falls back to the letter only without one", () => {
  assert.match(people, /useDirectoryPerson\(imageUrl \? null : userId\)/);
  assert.match(people, /url && !failed\s*\? <img className="cluster-person-picture"/);
  assert.match(people, /onError=\{\(\) => setFailed\(true\)\}/);
});

const spots = {
  "packages/renderer/src/features/notes/NoteDocument.tsx": [/<PersonPicture userId=\{person\.userId\} name=\{person\.userName\} \/>/, /<PersonPicture userId=\{version\.actorId\}/],
  "packages/renderer/src/features/collaboration/index.tsx": [/<PersonPicture userId=\{item\.userId\} name=\{item\.userName\} imageUrl=\{item\.avatarUrl\} \/>/],
  "packages/renderer/src/features/chat/ChatConversation.tsx": [/<PersonPicture userId=\{person\?\.id\}/],
  "packages/renderer/src/features/boards/BoardCardTile.tsx": [/<PersonPicture userId=\{member\.id\}/],
  "packages/renderer/src/features/boards/BoardCardPlanningFields.tsx": [/<PersonPicture userId=\{member\.id\}/],
  "packages/renderer/src/features/projects/ProjectWorkList.tsx": [/<PersonPicture userId=\{card\.assigneeId\}/],
  "packages/renderer/src/features/projects/ProjectAccessPanel.tsx": [/<PersonPicture userId=\{person\.userId\}/],
  "packages/renderer/src/features/projects/ProjectPortfolioInspector.tsx": [/<PersonPicture userId=\{member\.id\}/],
  "packages/renderer/src/features/projects/ProjectOverviewDashboard.tsx": [/<PersonPicture userId=\{item\.user\.id\}/],
  "packages/renderer/src/features/library/LibraryFolderManager.tsx": [/<PersonPicture userId=\{id\} name=\{name\} \/>/],
  "packages/renderer/src/features/admin/AdminUsersPage.tsx": [/<PersonPicture userId=\{account\.id\}/],
};
for (const [path, patterns] of Object.entries(spots)) {
  const source = read(path);
  check(`${path.split("/").pop()} shows people's pictures`, () => {
    for (const pattern of patterns) assert.match(source, pattern);
    // No hand-drawn letter bubbles for people left behind.
    const letters = source.split("\n").filter((line) => /(?:userName|displayName|assignee|person\.name|member\.name|\bname)\)?\.slice\(0, 1\)\.toUpperCase\(\)/.test(line));
    assert.deepEqual(letters.map((line) => line.trim().slice(0, 160)), [], "hand-drawn letter avatars left");
  });
}

check("Notes keep each person's cursor color as a ring around their picture", () => {
  const css = read("packages/renderer/src/features/notes/notes.css");
  assert.match(css, /\.pj-notes__people button::after \{[^}]*box-shadow: inset 0 0 0 1\.5px var\(--person-color\)/);
});

const shell = read("apps/desktop/Features/Shell/MainWindow.axaml");
const avatars = read("apps/desktop/Core/Avatars.cs");
check("The desktop app shows your picture in the sidebar", () => {
  assert.match(shell, /<Image Source="\{Binding UserPicture\}" Stretch="UniformToFill"/);
  assert.match(avatars, /Bitmap\.DecodeToWidth/);
  // Cluster-stored pictures need the session; pictures from elsewhere never get it.
  assert.match(avatars, /absolute\.Host != server\.BaseUrl\.Host\s*\? await External\.GetAsync/);
});

console.log(`${count} person picture checks passed`);
