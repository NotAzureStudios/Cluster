import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = path => readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const ts = read('packages/renderer/src/core/desktop.ts');
const go = read('tools/native/package-stager-go/durable_transfer.go');
let assertions=0;
const check = (title,test)=>{test();console.log('PASS',title);assertions++;};
check('Renderer uses same segment budget for all native append paths',()=>{
 assert.match(ts,/NATIVE_PACKAGE_ARCHIVE_SEGMENT_BYTES = 512 \* 1024/);
 const uses=ts.match(/NATIVE_PACKAGE_ARCHIVE_SEGMENT_BYTES/g)??[];
 assert.equal(uses.length,5,'one constant and four loop uses');
 assert.doesNotMatch(ts,/384 \* 1024/);
});
check('Go native helper still imposes independent max 4 MiB ceiling',()=>assert.match(go,/maxTransferChunk = 4 \* 1024 \* 1024/));
console.log(`${assertions}/${assertions} native transport bounds checks passed`);
