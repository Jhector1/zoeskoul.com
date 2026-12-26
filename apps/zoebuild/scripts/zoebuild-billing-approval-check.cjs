'use strict';
// Read-only validation of an operator-provided candidate. No model, Stripe or DB calls.
const {createRequire,registerHooks}=require('node:module');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
async function main(){
  const observations=process.argv[2]==='--observations';
  const changed=new Set(process.argv.slice(3));
  if(changed.size>16||[...changed].some(d=>!/^[0-9a-f]{64}$/.test(d)))throw Error('INVALID_OBSERVATIONS');
  const seen=new Set();
  if(process.argv.length!==2&&!observations)throw Error('INVALID_ARGUMENTS');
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
  const {requireVerification}=load('src/lib/build/billingVerification.ts');
  const validate=(model,operation)=>{
    const ops=candidate.operationalReviews.find(o=>o.provider===model.provider&&o.model===model.model);
    if(!ops)throw Error('UNKNOWN_MODEL');
    // A blocked observation must be publishable alongside healthy profiles.
    // No disabled record here can grant spend at runtime.
    if(observations){
      if(!changed.has(ops.verification?.approvalSha256))return null;
      if(ops.verification.outcome!=='verified')throw Error('NOT_VERIFIED');
      seen.add(ops.verification.approvalSha256);
    }
    if(operation&&ops.verification&&!ops.verification.policy.authorizedOperations.includes(operation))
      throw Error('UNAPPROVED_ROUTE');
    const policy=validateProductionZoeBuildBillingRegistry(candidate,model);
    if(observations||ops.verification)requireVerification(ops,new Date());
    return policy;
  };
  if(candidate.schemaVersion===1) {
    for(const op of ["freePlan","freeEdit","paidPlan","paidEdit"])validate(PROJECT_TEXT_CANDIDATE,op);
  }
  else {
    if(!observations&&candidate.invalidModels.length)throw Error('INVALID_MODEL');
    const {operationCandidate}=load('src/lib/build/zoeProductionBillingGate.ts');
    const {boundReviewedProjectTextPolicy}=load('src/lib/build/projectTextPolicyBounds.ts');
    for(const {evidence:{provider,model}} of candidate.profiles)
      validate({provider,model,tier:'economy',reason:'offline'});
    for(const [operation,key] of Object.entries(candidate.routes))if(key){
      if(observations&&!candidate.profiles.some(p=>p.evidence.provider+'/'+p.evidence.model===key))continue;
      const policy=validate(operationCandidate(candidate,operation),operation);
      if(policy)boundReviewedProjectTextPolicy(policy,operation.endsWith('Edit')?'agent_step':'short_text');
    }
  }
  if(changed.size!==seen.size)throw Error('UNVALIDATED_OBSERVATION');
  console.log('BILLING_APPROVAL_CANDIDATE=PASS');
}
main().catch(()=>{console.error('BILLING_APPROVAL_CANDIDATE=FAIL');process.exitCode=1;});
