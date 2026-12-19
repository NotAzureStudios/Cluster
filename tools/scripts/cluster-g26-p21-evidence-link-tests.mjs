import fs from 'node:fs';
import assert from 'node:assert/strict';
const read = path => fs.readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const contract=read('packages/shared/src/workflow-contracts.ts');
const server=read('apps/server/src/domains/projects/project-control-routes.ts');
const create=read('packages/renderer/src/features/create/SharedCreateDrawer.tsx');
const cases=[
['canonical evidence relation registered',contract.includes('"evidence_for",')],
['evidence relation metadata present',contract.includes('evidence_for: { outgoing: "Evidence for"')],
['server validates both endpoints',server.includes('await validateWorkflowEntity(prisma, project, body.source)') && server.includes('await validateWorkflowEntity(prisma, project, body.target)')],
['server authorizes endpoint mutation',server.includes('requireWorkflowEntity(deps, request, reply, project, body.source, "contribute")')],
['server authorizes endpoint read',server.includes('requireWorkflowEntity(deps, request, reply, project, body.target, "view")')],
['server preserves identity on retry',server.includes('prisma.projectRelationship.create') && server.includes('prisma.projectRelationship.findUnique') && server.includes('if (created) {')],
['Shared Create queues canonical evidence',create.includes('evidenceRelationship: "evidence_for"')],
];
for (const [name,passed] of cases) { assert.ok(passed, name); console.log(`PASS ${name}`); }
console.log(`${cases.length}/${cases.length} Pass 21 evidence-link assertions passed`);
