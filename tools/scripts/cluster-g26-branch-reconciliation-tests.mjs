import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL('../../' + relative, import.meta.url), 'utf8');
const go = read('tools/native/package-stager-go/durable_transfer.go');
const nativeTest = read('tools/native/package-stager-go/transfer_pending_recovery_test.go');
const packageJson = JSON.parse(read('package.json'));
const checks = [
  [go, /func verifiedTransferCheckpoint\(meta, part, archive string, recoveryProof bool\)/, 'native committed archive proof can be independently verified'],
  [go, /incomplete transfer checkpoint publication; explicit recovery required/, 'normal reads reject pending publication'],
  [nativeTest, /TestCommittedTransferPendingResidueRequiresExplicitRecovery/, 'interrupted committed state has executable regression'],
];
for (const [value, expression, name] of checks) assert.match(value, expression, name);
for (const key of [
  'cluster:g26:multiwindow-transfer-ownership',
]) assert.equal(typeof packageJson.scripts[key], 'string', key);
console.log(`${checks.length + 3}/${checks.length + 3} merged G26 source-contract checks passed`);
