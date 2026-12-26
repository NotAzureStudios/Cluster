import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const ts=(()=>{try{return require('typescript')}catch{return require(path.join(execFileSync('npm',['root','-g'],{encoding:'utf8'}).trim(),'typescript','lib','typescript.js'))}})();
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const read=(f)=>fs.readFileSync(path.join(root,f),'utf8');
const transpile=(file)=>{
 const result=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}});
 assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,`${file} syntax`);
 return result.outputText;
};
const evalModule=(filename,dependencies={})=>{
 const mod={exports:{}};
 vm.runInNewContext(transpile(filename),{module:mod,exports:mod.exports,console,process,require:(id)=>{if(Object.hasOwn(dependencies,id))return dependencies[id];throw Error(`Unhandled import: ${id}`)}},{filename});
 return mod.exports;
};
const shared=evalModule('packages/shared/src/tool-settings-contract.ts');
const DEFAULT_HOURS=shared.clusterResolveToolConfig('scheduler',{}).autoCloseHours;
const crypto={BOOT_SECRET_SETTING_KEYS:new Set(),SENSITIVE_SETTING_KEYS:new Set(),decryptSettingStorageValue:(_k,v)=>v,encryptSettingStorageValue:(_k,v)=>v,shouldEncryptSetting:()=>false,encryptedValueNeedsRotation:()=>false};
const servicesModule=evalModule('apps/server/src/app/server-services-settings-integrations.ts',{
 'node:fs/promises':{readFile:async()=>{const e=Error('ENOENT');e.code='ENOENT';throw e;}},
 '../core/setting-crypto.js':crypto,
 '../core/server-config-publication-journal.js':{hasPublicationJournal:async()=>false},
 '../core/server-config-preconditions.js':{},
 '../domains/access/configurable-tool-availability.js':{},
 '../core/auth.js':{}, '../core/data-layout.js':{}, '../core/server-network-deployment.js':{}, '../core/server-network-change-review.js':{NETWORK_REVIEW_KEYS:[]}, '../core/database-provider.js':{}, '../core/storage-migrations.js':{}, '../core/secret-store.js':{}, '../core/security-pin-credential.js':{},
});
const rows=new Map([
 ['schedulerAutoCloseHours',JSON.stringify(45)],
 ['studioDefaultMilestoneCadence',JSON.stringify('weekly')],
 ['ticketsRequireProject',JSON.stringify(null)],
 ['serverHost',JSON.stringify('internal-host')],
]);
let commits=0, notifications=0, tail=Promise.resolve();
const rowOperations=(state)=>({
 findMany:async({where}={})=>[...state].filter(([key])=>!where?.key?.in||where.key.in.includes(key)).map(([key,value])=>({key,value})),
 upsert:async({where,create,update})=>{state.set(where.key,state.has(where.key)?update.value:create.value)},
 deleteMany:async({where})=>{if(where.key)state.delete(where.key);else for(const key of where.key.in)state.delete(key)},
});
const prisma={
 appSetting:rowOperations(rows),
 timelineItem:{count:async()=>0},entityComment:{count:async()=>0},
 boardList:{findMany:async()=>[]},card:{count:async()=>0},
 $transaction:async(fn)=>{
   const next=tail.then(async()=>{
    const staging=new Map(rows);
    const result=await fn({appSetting:rowOperations(staging),$queryRaw:async()=>[{locked:1}]});
    rows.clear();for(const [k,v] of staging)rows.set(k,v);commits++;return result;
   });tail=next.catch(()=>undefined);return next;
 },
};
const idle={count:async()=>0,findMany:async()=>[],findFirst:async()=>null,aggregate:async()=>({_sum:{},_count:{}}),groupBy:async()=>[]};
const services=servicesModule.createSettingsIntegrationServices({
 CONFIG_FILE_PATH:'/nonexistent',DATA_LAYOUT:{},DATA_ROOT:'/nonexistent',SERVER_MANAGED_SETTING_KEYS:new Set(['serverHost']),
 app:{log:{error:()=>{},warn:()=>{}}},prisma,studioPermissionSettings:{},onStudioSettingsChanged:()=>{notifications++}
});
let passed=0;
async function check(name,fn){await fn();passed++;console.log('PASS '+name)}
await check('reset removes a saved value instead of pinning a literal default',async()=>{
 const baseline=await services.readSettingPreconditions(['schedulerAutoCloseHours']);
 const result=await services.resetSettingOverrides(['schedulerAutoCloseHours'],baseline);
 assert.equal(JSON.stringify(result.changedKeys),JSON.stringify(['schedulerAutoCloseHours']));
 assert(!rows.has('schedulerAutoCloseHours'));
 assert.equal((await services.readSettingPreconditions(['schedulerAutoCloseHours'])).schedulerAutoCloseHours.exists,false);
 assert.equal(shared.clusterResolveToolConfig('scheduler',await services.readSettings(true)).autoCloseHours,DEFAULT_HOURS);
});
await check('reset clears explicitly stored null rather than interpreting it as absent',async()=>{
 const b=await services.readSettingPreconditions(['ticketsRequireProject']);assert.equal(b.ticketsRequireProject.exists,true);assert.equal(b.ticketsRequireProject.value,null);
 await services.resetSettingOverrides(['ticketsRequireProject'],b);
 assert(!rows.has('ticketsRequireProject'));
 assert.equal(shared.clusterResolveToolConfig('tickets',await services.readSettings(true)).requireProject,false);
});
await check('stale reset cannot erase a concurrent admin update',async()=>{
 const b=await services.readSettingPreconditions(['studioDefaultMilestoneCadence']);
 await services.patchSettings({studioDefaultMilestoneCadence:'monthly'},b);
 const before=commits;
 await assert.rejects(services.resetSettingOverrides(['studioDefaultMilestoneCadence'],b),e=>e.code==='STUDIO_SETTINGS_CONFLICT'&&e.conflictingKeys.includes('studioDefaultMilestoneCadence'));
 assert.equal(JSON.parse(rows.get('studioDefaultMilestoneCadence')),'monthly');assert.equal(commits,before);
});
await check('missing row, incomplete expectation and server-managed setting all fail closed',async()=>{
 await assert.rejects(services.resetSettingOverrides(['schedulerAutoCloseHours'],{schedulerAutoCloseHours:{exists:true,value:45}}),e=>e.code==='STUDIO_SETTINGS_CONFLICT');
 await assert.rejects(services.resetSettingOverrides(['studioDefaultMilestoneCadence'],{}),/identify every selected field/);
 await assert.rejects(services.resetSettingOverrides(['serverHost'],{serverHost:{exists:true,value:'internal-host'}}),/server-managed/);
 assert.equal(JSON.parse(rows.get('serverHost')),'internal-host');
});
await check('reset changes only selected rows and sends runtime propagation when committed',async()=>{
 const pre=notifications;
 const b=await services.readSettingPreconditions(['studioDefaultMilestoneCadence']);
 await services.resetSettingOverrides(['studioDefaultMilestoneCadence'],b);
 assert.equal(notifications,pre+1);
 assert(!rows.has('studioDefaultMilestoneCadence'));
 assert.equal(JSON.parse(rows.get('serverHost')),'internal-host');
});
// Lightweight route harness: executable authorization/confirmation/endpoint logic
// is tested here, while all transaction logic above uses the real service code.
// The schema chain stub is not a substitute for a dependency-backed Zod test.
const validation={parse:v=>v,min(){return this},max(){return this},int(){return this},regex(){return this},strict(){return this},optional(){return this}};
const z={object:()=>validation,record:()=>validation,enum:()=>validation,boolean:()=>validation,number:()=>validation,string:()=>validation,unknown:()=>validation,literal:()=>validation,array:()=>validation};
const routeModule=evalModule('apps/server/src/domains/admin/admin-tool-routes.ts',{
 '@cluster/shared':{...shared, CLUSTER_ADMIN_CONFIGURABLE_TOOL_IDS:Object.keys(shared.CLUSTER_TOOL_SETTING_KEYS)},
 'zod':{z},
 'node:fs/promises':{},'node:path':{},
 './project-tool-settings.js':{projectCalendarViewSnapshot:async()=>({value:'agenda',source:'studio',revision:null}),updateProjectCalendarView:async()=>{}},
});
const registered=new Map();
let serveStaleSettings=false;
const app={get:(p,cb)=>registered.set('GET '+p,cb),put:(p,cb)=>registered.set('PUT '+p,cb),post:(p,cb)=>registered.set('POST '+p,cb)};
routeModule.registerAdminToolRoutes(app,{
 prisma:new Proxy(prisma,{get:(target,name)=>target[name]??idle}),getCurrentUser:async req=>({id:'a',isAdmin:!req.noAdmin}),decorateUserForClient:async user=>user,
 readSettings:()=>serveStaleSettings?Promise.resolve({schedulerAutoCloseHours:999}):services.readSettings(true),patchSettings:services.patchSettings,readSettingPreconditions:services.readSettingPreconditions,
 resetSettingOverrides:services.resetSettingOverrides,verifyStorageSchema:async()=>{},logSecurityEvent:async()=>{},dataLayout:{},
});
const endpoint=registered.get('POST /api/admin/tools/:tool/settings/:field/reset');
assert.equal(typeof endpoint,'function');
async function invoke(tool,field,body,noAdmin=false){
 const reply={statusCode:200,code(n){this.statusCode=n;return this},send(v){this.payload=v;return v}};
 const result=await endpoint({params:{tool,field},body,noAdmin},reply);
 return {status:reply.statusCode,result:result??reply.payload};
}
await check('reset endpoint rejects non-admin access',async()=>{
 const r=await invoke('timeline','defaultView',{},true);assert.equal(r.status,403);
});
await check('unknown tool setting field is rejected before changing DB',async()=>{
 const r=await invoke('timeline','serverHost',{expectedSetting:{exists:true,value:'internal-host'}});
 assert.equal(r.status,404);assert(rows.has('serverHost'));
});
await check('Studio-owned setting reset requires explicit impact acknowledgement',async()=>{
 rows.set('studioTimezone',JSON.stringify('UTC'));
 const b=(await services.readSettingPreconditions(['studioTimezone'])).studioTimezone;
 const denial=await invoke('scheduler','timezone',{expectedSetting:b});
 assert.equal(denial.status,409);assert.equal(denial.result.code,'TOOL_CONFIG_STUDIO_CONFIRMATION_REQUIRED');
 assert(rows.has('studioTimezone'));
 const permitted=await invoke('scheduler','timezone',{expectedSetting:b,acknowledgeStudioChanges:true});
 assert.equal(permitted.status,200);assert.equal(permitted.result.ok,true);assert(!rows.has('studioTimezone'));
 assert.equal(permitted.result.settingProvenance.find(x=>x.field==='timezone').source,'resolved');
});
await check('route rejects outdated expected value after another administrator saves',async()=>{
 rows.set('schedulerAutoCloseHours',JSON.stringify(41));
 const baseline=(await services.readSettingPreconditions(['schedulerAutoCloseHours'])).schedulerAutoCloseHours;
 await services.patchSettings({schedulerAutoCloseHours:75},{schedulerAutoCloseHours:baseline});
 const conflict=await invoke('scheduler','autoCloseHours',{expectedSetting:baseline});
 assert.equal(conflict.status,409);assert.equal(conflict.result.code,'TOOL_CONFIG_CONFLICT');
 assert.equal(JSON.parse(rows.get('schedulerAutoCloseHours')),75);
});
await check('tool-owned field reset returns refreshed config, preconditions and provenance',async()=>{
 const baseline=(await services.readSettingPreconditions(['schedulerAutoCloseHours'])).schedulerAutoCloseHours;
 const r=await invoke('scheduler','autoCloseHours',{expectedSetting:baseline});
 assert.equal(r.status,200);assert.equal(r.result.config.autoCloseHours,DEFAULT_HOURS);
 assert.equal(r.result.expectedSettings.schedulerAutoCloseHours.exists,false);
 assert.equal(r.result.settingProvenance.find(x=>x.field==='autoCloseHours').source,'resolved');
});
await check('absent DB row cannot resurrect from stale five-second Settings projection',async()=>{
 serveStaleSettings=true;
 const reply={statusCode:200,code(n){this.statusCode=n;return this},send(v){this.payload=v;return v}};
 const list=await registered.get('GET /api/admin/tools')({noAdmin:false},reply);
 const timeline=list.tools.find(x=>x.key==='scheduler');
 assert.equal(timeline.config.autoCloseHours,DEFAULT_HOURS);
 assert.equal(timeline.settingProvenance.find(x=>x.field==='autoCloseHours').source,'resolved');
 serveStaleSettings=false;
});
await check('resetting a disabled tool availability field restores its default and emits runtime notification',async()=>{
 rows.set('timelineEnabled',JSON.stringify(false));
 const before=notifications;
 const baseline=(await services.readSettingPreconditions(['timelineEnabled'])).timelineEnabled;
 const result=await invoke('timeline','enabled',{expectedSetting:baseline});
 assert.equal(result.status,200);assert.equal(result.result.config.enabled,true);
 assert.equal(notifications,before+1);assert(!rows.has('timelineEnabled'));
});
console.log(`${passed}/${passed} TD1 Tool Config atomic reset checks passed`);
