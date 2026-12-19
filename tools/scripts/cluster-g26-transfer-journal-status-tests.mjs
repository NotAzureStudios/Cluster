import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = (path) => readFileSync(new URL('../../'+path, import.meta.url), 'utf8');
const desktop = read('packages/renderer/src/core/desktop.ts');
const ui = ['packages/renderer/src/features/shell/TaskbarTransferCenter.tsx','packages/renderer/src/features/transfers/TransfersPage.tsx','packages/renderer/src/features/transfers/TransferParts.tsx','packages/renderer/src/features/transfers/transfer-activity.ts','packages/renderer/src/features/transfers/transfer-rows.ts'].map(read).join('\n');
const tests = [
 ['typed desktop status capability exists', /getNativeTransferQueueStatus\(\)/.test(desktop) && /"transfer.status"/.test(desktop)],
 ['status loaded independently of list request', /void getNativeTransferQueueStatus\(\)\.then/.test(ui)],
 ['invalid journal warning visible even without rows', /center\.journalInvalid \? <p className="tx-alert" role="alert"/.test(ui)],
 ['no takeover button for damaged journal', /standby: queueStatus\?\.blockedReason === "owned-by-another-window"/.test(ui) && /center\.standby && !center\.journalInvalid/.test(ui)],
 ['takeover failure can report damaged journal precisely', /result\?\.blockedReason === "journal-invalid"/.test(ui)],
 ['repair warning forbids deletion of retained files', /Do not delete the retained transfer files/.test(ui)],
];
for (const [label, value] of tests) assert.ok(value, label);
console.log(`${tests.length}/${tests.length} native transfer journal status contracts passed`);
