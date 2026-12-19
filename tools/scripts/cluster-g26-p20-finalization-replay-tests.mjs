import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const backend=read('apps/server/src/app/server-routes-media-whiteboards.ts');
const meta=read('apps/server/src/domains/projects/project-asset-routes.ts');
const checks=[
 ['server finalizer independently authorizes project contribution',/authorization.requireProjectResource\(request, reply, project, "library", "contribute"\)/.test(backend)],
 ['server verifies same upload id for existing finalized record',/existingByUpload.projectId !== params.projectId/.test(backend)],
 ['server accepts idempotent replay before consumed-session load',backend.indexOf('if (existingByUpload)')<backend.indexOf('const stored = await storeCompletedUpload')],
 ['server persists ingestSessionId for idempotent project asset',/ingestSessionId: body.uploadId/.test(backend)],
 ['server serializer hides private ingestSessionId',/ingestSessionId: _ingestSessionId/.test(meta)],
];
for(const [name,ok] of checks) assert.ok(ok,name);
console.log(`${checks.length}/${checks.length} G26 Pass 20 durable post-upload finalization replay source assertions passed`);
