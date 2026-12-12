const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../../../..'),web=path.join(root,'apps/zoebuild/src/lib/build');
const ts=require(require.resolve('typescript',{paths:[path.join(root,'apps/zoebuild'),root,__dirname]}));
const Module=require('node:module');
function compile(name,mocks={}){const file=path.join(web,name+'.ts'),mod={exports:{}};const req=Module.createRequire(file);new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>Object.hasOwn(mocks,n)?mocks[n]:n.startsWith('.')?compile(n.slice(2),mocks):req(n),mod,mod.exports);return mod.exports;}
(async()=>{
process.env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER='fly';process.env.ZOEBUILD_FLY_ORGANIZATION_ID='123';
const secret='a'.repeat(64),nonce='b'.repeat(64),project='project_1';
const origin=compile('reactPreviewApplicationOrigin'),host=origin.nativePreviewProjectLabel(project)+'.fly.dev';
let row={providerRef:'fixture-app',secretRef:'fixture-secret',status:'ready',config:{hostname:host,schemaVersion:1,appNumericId:456,organizationId:123}},duplicates=false;
const mocks={'server-only':{},'@zoeskoul/platform-server/prisma':{prisma:{buildResource:{findMany:async ({where})=>{assert.equal(where.type,'preview_origin');return where.buildProjectId===project&&row?(duplicates?[row,row]:[row]):[];}}}},'@zoeskoul/platform-server/security/buildSecretStore':{createBuildSecretStore:()=>({read:async({buildProjectId,secretRef})=>{assert.equal(buildProjectId,project);assert.equal(secretRef,'fixture-secret');return {transportSecret:secret};}})}};
const auth=compile('reactPreviewFlyOriginAuthority',mocks).authorizeFlyReceiverTransport;
const input={host,transportSecret:secret,nonce:null};assert.equal(await auth(input),true);
assert.match(await auth({...input,nonce}),/^[a-f0-9]{64}$/);
assert.equal(await auth({...input,transportSecret:'c'.repeat(64)}),null);
assert.equal(await auth({...input,host:origin.nativePreviewProjectLabel('project_2')+'.fly.dev'}),null);
row.status='provisioning';assert.equal(await auth(input),null);assert.match(await auth({...input,nonce}),/^[a-f0-9]{64}$/);
row.status='deleting';assert.equal(await auth({...input,nonce}),null);row.status='ready';
row.config.appNumericId=0;assert.equal(await auth(input),null);row.config.appNumericId=456;
duplicates=true;assert.equal(await auth(input),null);duplicates=false;
row.config.organizationId=456;assert.equal(await auth(input),null);row.config.organizationId=123;
process.env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER='managed-domain';assert.equal(await auth(input),null);
console.log('DURABLE_RECEIVER_BINDING_AUTHORITY=PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
