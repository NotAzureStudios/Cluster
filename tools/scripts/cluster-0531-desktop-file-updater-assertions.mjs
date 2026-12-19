import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const ts = read('packages/renderer/src/core/desktop.ts');
const ui = read('packages/renderer/src/features/settings/DesktopDevicePackagesPanel.tsx');
const go = read('tools/native/package-stager-go/file_update_sync.go');
const checks = [
  ['renderer cannot provide paths', !ts.includes('package.destination.setPath') && ts.includes('Never accept destination paths')],
  ['signed managed files remain authoritative', go.includes('compareManagedDestination(o, destination)') && go.includes('recoverDestinationPending')],
  ['update fresh entitlement check remains', ui.includes('This Package is no longer an authorized device target.')],
  ['renderer refreshes local history after native completion', ui.includes('file_update_complete') && ui.includes('getNativePackageDestinations().then')],
  ['users can save and forget folder', ui.includes('Save destination folder') && ui.includes('Forget destination')],
  ['users can compare reported release to current target', ui.includes('destination.reportedArtifactSha256 === target.release.artifactSha256')],
  ['file update still has rollback and replacement', ui.includes('Roll back selected folder') && ui.includes('Replace conflicting files')],
];
const expected = [
  'package.previewFiles', 'package.syncFiles', 'package.replaceFiles', 'package.rollbackFiles',
  'package.auditManaged', 'package.destination.list', 'package.destination.choose', 'package.destination.remove',
];
for (const name of expected) {
  checks.push([`${name} present in renderer bridge`, ts.includes(`"${name}"`)]);
}
for (const [name, passed] of checks) {
  assert.ok(passed, name);
  console.log('PASS', name);
}
console.log(`${checks.length}/${checks.length} Desktop updater source-contract checks passed`);
