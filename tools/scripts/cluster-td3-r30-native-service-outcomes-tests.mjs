/** TD3 R30: local Git actions are claimed once and report what happened. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const git = readFileSync(resolve(root, 'packages/renderer/src/features/desktop/DesktopWorkstationPanel.tsx'), 'utf8');
const tests = [];
const test = (name, callback) => tests.push([name, callback]);
test('Git mutation, clone, and background task claims are synchronous',()=>{
 assert.match(git,/const inFlightMutations = useRef\(new Set<string>\(\)\);/);
 assert.match(git,/if \(inFlightMutations\.current\.has\(key\)\) return false;/);
 for (const action of ['mutateNativeLocalGit','cloneNativeLocalRepository','runNativeLocalTask','startNativeLocalGitOperation','initializeNativeLocalGit']) {
  const start = git.indexOf(`await ${action}(`);
  assert.ok(start>0, action);
  assert.ok(git.lastIndexOf('claimNativeIntent(',start)>git.lastIndexOf('async function ',start),action);
 }
 assert.ok((git.match(/releaseNativeIntent\(/g)||[]).length>=6);
});
test('Git follow-up LFS refresh failures do not invite duplicate mutations',()=>{
 assert.match(git,/const result = await mutateNativeLocalGit/);
 assert.match(git,/Git \$\{action\.replace\("\.", " "\)\} completed locally, but LFS status could not be refreshed/);
 assert.match(git,/do not repeat the mutation/);
});
let passed=0;
for(const [name,check] of tests){try{await check();console.log('PASS',name);passed++}catch(error){console.error('FAIL',name,error);process.exitCode=1}}
console.log(`${passed}/${tests.length} TD3 R30 native outcome tests passed`);
