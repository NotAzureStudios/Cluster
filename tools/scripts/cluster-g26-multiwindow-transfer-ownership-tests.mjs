import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source = (path) => readFileSync(new URL('../../'+path, import.meta.url), 'utf8');
const ts = source('packages/renderer/src/core/desktop.ts');
const ui = ['packages/renderer/src/features/shell/TaskbarTransferCenter.tsx','packages/renderer/src/features/transfers/TransfersPage.tsx','packages/renderer/src/features/transfers/TransferParts.tsx','packages/renderer/src/features/transfers/transfer-activity.ts','packages/renderer/src/features/transfers/transfer-rows.ts'].map(source).join('\n');
const contract = [
  [ts, /claimNativeTransferQueue\(\)/, 'typed renderer capability for manual claim'],
  [ui, /Take over/, 'takeover button visible on standby queue'],
  [ui, /ownedByAnotherWindow/, 'read-only queue explained in Transfer Center'],
];
let passed=0;
for(const [text,pattern,name] of contract){assert.match(text,pattern,name);passed++;}
console.log(`${passed}/${passed} multi-window queue source contract assertions passed`);
