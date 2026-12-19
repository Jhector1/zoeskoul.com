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
  validateProductionZoeBuildBillingRegistry(candidate,PROJECT_TEXT_CANDIDATE);
  console.log('BILLING_APPROVAL_CANDIDATE=PASS');
}
main().catch(()=>{console.error('BILLING_APPROVAL_CANDIDATE=FAIL');process.exitCode=1;});
