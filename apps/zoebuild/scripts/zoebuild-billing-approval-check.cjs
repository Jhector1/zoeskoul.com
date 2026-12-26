'use strict';
// Read-only validation of an operator-provided candidate. No model, Stripe or DB calls.
const {createRequire,registerHooks}=require('node:module');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
async function main(){
  if(process.argv.length!==2)throw Error('INVALID_ARGUMENTS');
  const app=resolve(__dirname,'..');
  const appRequire=createRequire(resolve(app,'package.json'));
  const dbRequire=createRequire(resolve(app,'../../packages/db/package.json'));
  if(appRequire('./package.json').name!=='@zoeskoul/zoebuild')throw Error('APP_IDENTITY');
  const marker=appRequire.resolve('next/dist/compiled/server-only/empty.js');
  registerHooks({resolve(specifier,context,next){return specifier==='server-only'?{url:pathToFileURL(marker).href,shortCircuit:true}:next(specifier,context);}});
  const tsconfig=resolve(app,'tsconfig.json');
  dbRequire('tsx/cjs/api').register({tsconfig});
  (await import(pathToFileURL(dbRequire.resolve('tsx/esm/api')).href)).register({tsconfig});
  let size=0;const chunks=[];
  for await(const chunk of process.stdin){size+=chunk.length;if(size>65536)throw Error('APPROVAL_TOO_LARGE');chunks.push(chunk);}
  const load=p=>appRequire(resolve(app,p));
  const {parseProductionAiBillingRegistry}=load('src/lib/build/productionAiBillingRegistry.ts');
  const {validateProductionZoeBuildBillingRegistry}=load('src/lib/build/reviewedAiBillingRegistry.ts');
  const {PROJECT_TEXT_CANDIDATE}=load('src/lib/build/projectTextPolicyBounds.ts');
  const candidate=parseProductionAiBillingRegistry(Buffer.concat(chunks).toString('utf8'));
  if(candidate.schemaVersion===1) validateProductionZoeBuildBillingRegistry(candidate,PROJECT_TEXT_CANDIDATE);
  else {
    if(candidate.invalidModels.length)throw Error('INVALID_MODEL');
    const {operationCandidate}=load('src/lib/build/zoeProductionBillingGate.ts');
    const {boundReviewedProjectTextPolicy}=load('src/lib/build/projectTextPolicyBounds.ts');
    for(const {evidence:{provider,model}} of candidate.profiles)
      validateProductionZoeBuildBillingRegistry(candidate,{provider,model,tier:'economy',reason:'offline'});
    for(const [operation,key] of Object.entries(candidate.routes))if(key){
      const policy=validateProductionZoeBuildBillingRegistry(candidate,operationCandidate(candidate,operation));
      boundReviewedProjectTextPolicy(policy,operation.endsWith('Edit')?'agent_step':'short_text');
    }
  }
  console.log('BILLING_APPROVAL_CANDIDATE=PASS');
}
main().catch(()=>{console.error('BILLING_APPROVAL_CANDIDATE=FAIL');process.exitCode=1;});
