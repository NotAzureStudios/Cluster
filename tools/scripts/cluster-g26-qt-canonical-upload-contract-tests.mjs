import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const text = file => readFileSync(new URL('../../'+file,import.meta.url),'utf8');
const server=text('apps/server/src/domains/uploads/upload-session-routes.ts');
const lib=text('apps/server/src/domains/library/mounted-library-routes.ts');
const runtime=text('apps/server/src/domains/uploads/upload-session-runtime.ts');
const checks = [
 [server,/app\.post\("\/api\/uploads"/, 'server session create route'],
 [server,/app\.get\("\/api\/uploads\/:uploadId"/, 'server session GET route'],
 [server,/app\.put\("\/api\/uploads\/:uploadId\/chunks"/, 'server chunk route'],
 [server,/app\.post\("\/api\/uploads\/:uploadId\/resume"/, 'server resume route'],
 [server,/app\.post\("\/api\/uploads\/:uploadId\/complete"/, 'server completion route'],
 [server,/app\.delete\("\/api\/uploads\/:uploadId"/, 'server abort/cleanup route'],
 [runtime,/existing\.ownerId === input\.ownerId/, 'server idempotency tied to owner'],
 [runtime,/code: "UPLOAD_OFFSET_CONFLICT", receivedBytes/, 'server conflict emits authoritative offset'],
 [lib,/app\.post\("\/api\/desktop-libraries\/from-upload"/, 'real library commit route'],
 [runtime,/upload: sessionMetadata\(session\)/, 'GET and resume response includes wrapped session metadata'],
 [runtime,/export async function consumeCompletedUpload\(/, 'Completed upload custody belongs to explicit consumer'],
];
let passed=0;
for(const [body,regex,label] of checks){ assert.match(body,regex,label);passed++; }
console.log(`${passed}/${passed} canonical Qt upload/source contract assertions passed`);
