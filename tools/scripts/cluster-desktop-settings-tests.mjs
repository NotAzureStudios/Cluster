/** What the web app asks of Cluster Desktop is what Cluster Desktop answers. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
const root = resolve(import.meta.dirname, '../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const web = read('packages/renderer/src/core/desktop.ts');
const bridge = read('apps/desktop/Features/Web/NativeBridge.cs');

test('both sides know the same app capabilities', () => {
  for (const name of ['app.settings', 'app.settings.set', 'app.badge', 'app.progress', 'app.route']) {
    assert.ok(web.includes(`"${name}"`), `web: ${name}`);
    assert.ok(bridge.includes(`case "${name}"`), `desktop: ${name}`);
  }
  for (const key of ['startWithWindows', 'quitOnClose', 'notifications', 'shortcuts']) {
    assert.ok(bridge.includes(`r.Flag("${key}")`), key);
    assert.ok(read('packages/renderer/src/features/desktop/DesktopSettings.tsx').includes(`${key}:`), key);
  }
});

test('desktop notifications follow the desktop switch, not the browser permission', () => {
  assert.match(read('packages/renderer/src/features/application/modules/ApplicationProjectTabs.tsx'), /canSeeNotifications && systemNotifications/);
});

test('a file dropped outside a drop area never replaces the app', () => {
  assert.match(read('packages/renderer/src/index.tsx'), /ignoreStrayFileDrops\(\);/);
  assert.match(read('packages/renderer/src/features/chat/ChatConversation.tsx'), /onDrop=\{/);
});

test('uninstalling takes the startup entry with it', () => {
  assert.match(read('apps/desktop/installer/Cluster.nsi'), /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "ClusterDesktop"/);
  assert.match(read('apps/desktop/Platform/Windows/WindowsIntegration.cs'), /const string Name = "ClusterDesktop"/);
});

test('the built app is run on Windows before it ships', () => {
  assert.match(read('.github/workflows/desktop-app.yml'), /--app \(Join-Path/);
  assert.ok(readdirSync(resolve(root, 'apps/desktop/tools/Checks')).includes('AppCheck.cs'));
});
