import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../../'+name,import.meta.url),'utf8');
const api=read('apps/server/src/app/server-routes-media-whiteboards.ts');
const renderer=read('packages/renderer/src/core/desktop.ts');
const checks=[
 ['renderer previously expected upload capability',/"transfer.uploadProjectFile"/.test(renderer)],
 ['renderer previously expected download capability',/"transfer.download"/.test(renderer)],
 ['server endpoint requires project contribution',/authorization.requireProjectResource\(request, reply, project, "library", "contribute"\)/.test(api)],
 ['server endpoint requires verified upload ID',/uploadId: z.string\(\).uuid\(\)/.test(api)],
];
for(const [name,ok] of checks)assert.ok(ok,name);
console.log(`${checks.length}/${checks.length} transfer admission assertions passed`);
