import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { colorShades, contrastRatio, describeColor, formatColor, normalizeHex, parseColorsFromText, readableTextColor } from '../../packages/renderer/src/core/color.ts';
import { normalizePaletteHex, paletteSwatches, parsePaletteBody, serializePaletteBody, PALETTE_COLOR_LIMIT, PERSONAL_PALETTE_SOURCE } from '../../apps/server/src/domains/library/library-palettes.ts';
import { createLibraryAccessService } from '../../apps/server/src/domains/library/library-access-service.ts';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const palettes = read('apps/server/src/domains/library/library-palettes.ts');
const routes = read('apps/server/src/domains/library/library-routes.ts');
const serialization = read('apps/server/src/domains/library/library-item-serialization.ts');
const window_ = read('packages/renderer/src/features/palettes/PaletteWindow.tsx');
const store = read('packages/renderer/src/features/palettes/palette-store.ts');
const colorField = read('packages/renderer/src/components/ColorField.tsx');
const notes = read('packages/renderer/src/features/notes/NoteDocument.tsx');
const library = read('packages/renderer/src/features/library/LibraryWorkspacePage.tsx');
const media = read('packages/renderer/src/features/projects/ProjectMedia.tsx');
const app = read('packages/renderer/src/features/application/ClusterApplication.tsx');
const access = read('apps/server/src/domains/library/library-access-service.ts');

let checks = 0;
function check(name, fn) { fn(); checks++; console.log(`PASS ${name}`); }

// Color math
check('hex normalizes, expands shorthand and falls back', () => {
  assert.equal(normalizeHex('#2563EB'), '#2563eb');
  assert.equal(normalizeHex('#abc'), '#aabbcc');
  assert.equal(normalizeHex('nope', '#000000'), '#000000');
});
check('formats copy as HEX, RGB and HSL', () => {
  assert.equal(formatColor('#2563eb', 'hex'), '#2563EB');
  assert.equal(formatColor('#ff0000', 'rgb'), 'rgb(255, 0, 0)');
  assert.equal(formatColor('#ff0000', 'hsl'), 'hsl(0, 100%, 50%)');
});
check('contrast ratio matches WCAG for black and white', () => {
  assert.equal(Number(contrastRatio('#000000', '#ffffff').toFixed(1)), 21);
  assert.equal(contrastRatio('#777777', '#777777'), 1);
  assert.equal(readableTextColor('#ffffff'), '#000000');
  assert.equal(readableTextColor('#1e3a8a'), '#ffffff');
});
check('shades run light to dark and contain the color exactly once', () => {
  for (const hex of ['#2563eb', '#fde68a', '#0f172a', '#16a34a', '#ffffff', '#000000']) {
    const shades = colorShades(hex);
    assert.equal(shades.length, 11);
    assert.deepEqual(shades.map((shade) => shade.step), [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]);
    assert.equal(shades.filter((shade) => shade.base).length, 1);
    assert.equal(shades.find((shade) => shade.base).hex, hex);
    const light = shades.map((shade) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(shade.hex.slice(i, i + 2), 16)); return r + g + b; });
    for (let index = 1; index < light.length; index++) assert.ok(light[index] <= light[index - 1], `${hex} step ${shades[index].step} is not darker`);
  }
});
check('pasted text yields HEX, short HEX, RGB and HSL codes in order', () => {
  assert.deepEqual(parseColorsFromText('Brand: #2563EB, accent #f0a; rgb(22, 163, 74) and hsl(0 100% 50%)'), ['#2563eb', '#ff00aa', '#16a34a', '#ff0000']);
});
check('bare six-character codes need a digit, so words are not colors', () => {
  assert.deepEqual(parseColorsFromText('decade facade 2563eb'), ['#2563eb']);
  assert.deepEqual(parseColorsFromText('rgb(300, 0, 0)'), []);
});
check('pasted codes are unique and capped', () => {
  assert.deepEqual(parseColorsFromText('#111111 #111111 #222222'), ['#111111', '#222222']);
  assert.equal(parseColorsFromText(Array.from({ length: 60 }, (_, i) => `#${String(i).padStart(6, '0')}`).join(' ')).length, 48);
});
check('colors get a readable fallback name', () => {
  assert.equal(describeColor('#ffffff'), 'White');
  assert.equal(describeColor('#2563eb'), 'Blue');
  assert.equal(describeColor('#16a34a'), 'Green');
});

// Palette body
check('server hex accepts shorthand and rejects junk', () => {
  assert.equal(normalizePaletteHex('ABC'), '#aabbcc');
  assert.equal(normalizePaletteHex('#2563eb'), '#2563eb');
  assert.equal(normalizePaletteHex('url(x)'), null);
});
check('palette body drops malformed colors and duplicates', () => {
  const body = parsePaletteBody(JSON.stringify({ colors: [{ hex: '#2563EB', name: ' Brand ' }, { hex: 'not-a-color' }, '#2563eb', '#2563eb', { hex: '#2563eb', name: 'Brand' }], projectIds: ['p1', 'p1', '', 7] }));
  assert.deepEqual(body.colors, [{ hex: '#2563eb', name: 'Brand' }, { hex: '#2563eb', name: '' }]);
  assert.deepEqual(body.projectIds, ['p1']);
});
check('palette body survives empty or broken JSON', () => {
  assert.deepEqual(parsePaletteBody(''), { colors: [], projectIds: [] });
  assert.deepEqual(parsePaletteBody('{nope'), { colors: [], projectIds: [] });
});
check('palette body caps colors and round-trips', () => {
  const many = { colors: Array.from({ length: 80 }, (_, i) => ({ hex: `#${i.toString(16).padStart(6, '0')}`, name: '' })), projectIds: [] };
  const body = parsePaletteBody(serializePaletteBody(many));
  assert.equal(body.colors.length, PALETTE_COLOR_LIMIT);
  assert.deepEqual(parsePaletteBody(serializePaletteBody(body)), body);
});
check('cards get a short swatch list', () => {
  assert.equal(paletteSwatches(JSON.stringify({ colors: Array.from({ length: 20 }, (_, i) => `#0000${String(i).padStart(2, '0')}`) })).length, 12);
});

// Server wiring
check('palette routes are registered with Library access checks', () => {
  assert.ok(routes.includes('registerLibraryPaletteRoutes({'));
  for (const route of ['app.get("/api/library/palettes"', 'app.get("/api/library/palettes/:itemId"', 'app.post("/api/library/palettes"', 'app.patch("/api/library/palettes/:itemId"']) assert.ok(palettes.includes(route), route);
  assert.ok(palettes.includes('findAccessibleItem(request, reply, body.parentId, "contribute")'));
  assert.ok(palettes.includes('REVISION_CONFLICT'));
});
check('only admins and settings editors change the studio palette', () => {
  assert.ok(palettes.includes('hasToolPermission(context.user, context.decorated?.workspaceRole, "settings", "edit")') || palettes.includes('"settings", "edit"'));
  assert.ok(routes.includes('STUDIO_PALETTE_MANAGED'));
});
check('the studio palette cannot be trashed, archived or bulk renamed', () => {
  assert.ok(routes.includes("The studio palette can't be moved to Trash."));
  assert.ok(routes.includes('["archive", "trash", "rename"].includes(body.action) && items.some((item: any) => item.type === "palette" && item.source === STUDIO_PALETTE_SOURCE)'));
});
check('palette cards carry swatches, not the JSON body', () => {
  assert.ok(serialization.includes('paletteColors'));
  assert.ok(serialization.includes('studioPalette'));
});

// Renderer wiring
check('palette window autosaves with the revision and copies codes', () => {
  assert.ok(window_.includes('expectedRevision: revision.current'));
  assert.ok(window_.includes('copyColor('));
  assert.ok(window_.includes('colorShades('));
  assert.ok(window_.includes('EyeDropper'));
  assert.ok(window_.includes('parseColorsFromText('));
  assert.ok(window_.includes('ClusterMultiSelect'));
});
check('copy format is remembered and the copy says so', () => {
  assert.ok(store.includes('cluster.palette-copy-format'));
  assert.ok(store.includes('navigator.clipboard.writeText'));
  assert.ok(store.includes('showToast'));
});
check('color pickers list palettes before suggested colors', () => {
  assert.ok(colorField.includes('usePalettes()'));
  assert.ok(colorField.indexOf('palette-picker') < colorField.indexOf('aria-label="Suggested colors"'));
  assert.ok(!colorField.includes('function hexToHsl'), 'color math is shared from core/color');
});
check('note text colors include palettes', () => {
  assert.ok(notes.includes('usePalettes(menu === "color" && !outside)'), 'the studio\'s palettes stay inside the studio');
  assert.ok(notes.includes('pj-notes__swatches--palette'));
});
check('Library creates, opens and previews palettes', () => {
  assert.ok(library.includes('id: "new-palette"'));
  assert.ok(library.includes('if (item.type === "palette") { setPaletteOpenId(item.id); return; }'));
  assert.ok(read('packages/renderer/src/features/library/LibraryCardPicture.tsx').includes('<PaletteStrip colors={item.paletteColors} variant="card" />') && library.includes('<LibraryCardPicture '));
  assert.ok(library.includes('<PaletteWindow id={paletteOpenId}'));
});
check('projects show their palettes outside the media grid', () => {
  assert.ok(media.includes('item.type !== "palette"'));
  assert.ok(media.includes('entry.palette.projectIds.includes(project.id)'));
  assert.ok(media.includes('id: "palette", label: "Color palette"'));
  assert.ok(app.includes('setPaletteProject(projectId)'));
});

// Personal palettes
const accessService = createLibraryAccessService({ prisma: {}, getCurrentUser: async () => null, decorateUserForClient: async (user) => user, hasTargetAccess: () => true });
const personal = { id: 'p1', type: 'palette', source: PERSONAL_PALETTE_SOURCE, ownerId: 'u1', parentId: null };
const contextFor = (user) => ({ user, decorated: user, rules: [], folderPermissions: [], folderParents: new Map() });
check('a personal palette is open to its owner only', () => {
  assert.equal(accessService.explainAccess(contextFor({ id: 'u1' }), personal, 'manage').allowed, true);
  const other = accessService.explainAccess(contextFor({ id: 'u2' }), personal, 'view');
  assert.equal(other.allowed, false);
  assert.equal(other.reasonCode, 'DENY');
  assert.ok(access.indexOf('"personal-palette"') < access.indexOf('if (item.ownerId === context.user.id) return'));
});
check('everyone gets one personal palette, made on first use', () => {
  assert.ok(palettes.includes('await ensurePersonalPalette(context.user.id);'));
  assert.ok(palettes.includes('ownerId: userId, creatorId: userId, lastEditorId: userId, generatedForUserId: userId'));
  assert.ok(palettes.includes('visibility: "private"'));
  assert.ok(palettes.includes('ensuringPersonal.set(userId, pending)'));
});
check("someone else's personal palette stays hidden, admins included", () => {
  assert.ok(palettes.includes('return item.source === PERSONAL_PALETTE_SOURCE && item.ownerId !== context?.user?.id;'));
  assert.equal((palettes.match(/isOthersPersonal\(context, (item|existing)\)/g) || []).length, 3);
  assert.ok(routes.includes('{ OR: [{ source: { not: PERSONAL_PALETTE_SOURCE } }, { ownerId: context.user?.id || "__no_library_user__" }] }'));
});
check('only the owner edits a personal palette, and it keeps no project list', () => {
  assert.ok(palettes.includes('if (item.source === PERSONAL_PALETTE_SOURCE) return item.ownerId === context?.user?.id;'));
  assert.ok(palettes.includes('projectIds: unassigned ? [] : body.projectIds'));
});
check('a personal palette cannot be trashed, archived, moved or edited outside its window', () => {
  assert.ok(routes.includes('["move", "archive", "trash"].includes(body.action) && items.some((item: any) => item.type === "palette" && item.source === PERSONAL_PALETTE_SOURCE)'));
  assert.ok(routes.includes('Your personal palette can\'t be moved to Trash.'));
  assert.ok(routes.includes('code: "PERSONAL_PALETTE_MANAGED", error: "Edit your palette from its palette window."'));
});
check('saving a color appends once, checks the revision and stops when full', () => {
  assert.ok(palettes.includes('app.post("/api/library/palettes/mine/colors"'));
  assert.ok(palettes.includes('if (current.colors.some((color) => color.hex === hex)) return { ok: true, added: false'));
  assert.ok(palettes.includes('code: "PALETTE_FULL"'));
  assert.ok(palettes.includes('where: { id: item.id, revision: item.revision }'));
});
check('color pickers show your palette with a save button', () => {
  assert.ok(colorField.includes('entry.palette.colors.length || entry.palette.personal'));
  assert.ok(colorField.includes('onClick={() => void savePersonalColor(safeValue)}'));
  assert.ok(!/<em>(Studio|Yours|This project)<\/em>/.test(colorField), 'picker rows show only the palette name');
  assert.ok(store.includes('"/api/library/palettes/mine/colors"'));
});
check('other palettes can save a color or shade to your palette', () => {
  assert.ok(window_.includes('Save to my palette'));
  assert.ok(window_.includes('onClick={() => void savePersonalColor(shade.hex)}'));
  assert.ok(window_.includes('Only you can see this palette.'));
  assert.ok(serialization.includes('personalPalette: item.type === PALETTE_TYPE && item.source === PERSONAL_PALETTE_SOURCE'));
});

console.log(`${checks} color palette checks passed`);
