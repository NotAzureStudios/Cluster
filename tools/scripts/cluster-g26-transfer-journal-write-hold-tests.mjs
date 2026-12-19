import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (name) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const desktop = read('packages/renderer/src/core/desktop.ts');
const ui = ['packages/renderer/src/features/shell/TaskbarTransferCenter.tsx','packages/renderer/src/features/transfers/TransfersPage.tsx','packages/renderer/src/features/transfers/TransferParts.tsx','packages/renderer/src/features/transfers/transfer-activity.ts','packages/renderer/src/features/transfers/transfer-rows.ts'].map(read).join('\n');
const checks = [
 ['renderer declares new blocked reason', /"journal-write-failed"/.test(desktop)],
 ['Desktop UI provides explicit journal reload action', /center\.journalWriteFailed \? <p[\s\S]*?Retry journal<\/ClusterButton>/.test(ui)],
 ['Desktop shows retained data warning', /previous journal and retained files have not been deleted/.test(ui)],
 ['corrupt journal still has a separate non-takeover warning', /center\.journalInvalid \? <p/.test(ui) && /owned-by-another-window/.test(ui)],
];
for (const [label, truth] of checks) assert.ok(truth, label);
console.log(`${checks.length}/${checks.length} post-admission transfer journal write-hold contracts passed`);
