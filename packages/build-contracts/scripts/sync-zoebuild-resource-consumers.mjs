// Cross-language projection of the canonical policy. No independent limits.
// Preserve existing source bytes (and reviewed controller digests) when the
// values already agree. A changed canonical policy requires new reviewed
// images/controller pins; never rewrite a deployed migration or old evidence.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {getProductionAppOrigin} from '../../app-config/src/index.ts';
import {zoeBuildSiteBadgeScript} from '../../../apps/zoebuild/src/components/chrome/zoeBuildBrand.ts';
import {ZOEBUILD_HOSTING_LIMITS as h,ZOEBUILD_RENDERER_LIMITS as r,ZOEBUILD_TIMING as timing,ZOEBUILD_PREVIEW_CAPACITY as preview,assertZoeBuildTimingPolicy} from '../src/zoebuildResourcePolicy.ts';

import {HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT} from '../../../apps/zoebuild/src/lib/build/hostedCustomDomainPair.ts';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const args=process.argv.slice(2);
if(args.length!==1||!['--check','--write'].includes(args[0]))throw Error('Expected --check or --write');
assertZoeBuildTimingPolicy();
const changes=[];
const factor='[0-9][0-9_]*(?:[ \\t]*\\*[ \\t]*[0-9][0-9_]*)*';
function numberValue(expression){
  return expression.split('*').map(s=>Number(s.replaceAll('_','').trim())).reduce((a,b)=>a*b,1);
}
function replaceNumber(source,prefix,suffix,value,count=1){
  const pattern=new RegExp(`(${prefix})(${factor})(${suffix})`,'gm');
  const matches=[...source.matchAll(pattern)];
  if(matches.length!==count)throw Error(`Unexpected policy projection shape: ${prefix}`);
  if(!Number.isSafeInteger(value)||value<=0)throw Error('Invalid canonical policy value');
  return source.replace(pattern,(_,before,number,after)=>before+(numberValue(number)===value?number:String(value))+after);
}
function project(path,transform){
  const target=resolve(root,path),before=readFileSync(target,'utf8'),after=transform(before);
  if(after!==before)changes.push({target,path,after});
}
function py(source,fields){
  for(const [key,value] of Object.entries(fields))source=replaceNumber(source,`^${key}[ \\t]*=[ \\t]*`,'[ \\t]*$',value);
  return source;
}
const executorImagePolicy={defaultPerOwner:preview.defaultPerOwner,defaultActorLimit:preview.defaultActorLimit,
  imageMultiplier:preview.imageMultiplier,...timing.executorImages};
project('zoe-infra/hosts/runner/shared/preview-image-policy.generated.json',()=>JSON.stringify(executorImagePolicy,null,2)+'\n');
const host='zoe-infra/hosts/zoebuild';
project(`${host}/hosting-resource-policy.generated.json`,before=>{
  const parsed=JSON.parse(before);
  if(Object.keys(parsed).sort().join(',')!==Object.keys(h).sort().join(','))throw Error('Unexpected generated hosting policy fields');
  return Object.entries(h).every(([k,v])=>parsed[k]===v)?before:JSON.stringify(h,null,2)+'\n';
});
for(const path of [`${host}/publish-control/production_route_grants.py`,`${host}/production/deployment/renewal_control_transition.py`]){
  project(path,source=>py(source,{MAX_CUSTOM_HOSTS:HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT}));
}
project(`${host}/publish-control/publication_http.py`,source=>{
  const pattern=/^BRANDING_SCRIPT=.*\.encode\(['"]ascii['"]\)$/gm;
  if([...source.matchAll(pattern)].length!==1)throw Error('Unexpected branding projection shape');
  return source.replace(pattern,()=>`BRANDING_SCRIPT=${JSON.stringify(zoeBuildSiteBadgeScript({mode:'published',editorOrigin:getProductionAppOrigin('zoebuild')}))}.encode('ascii')`);
});
project(`${host}/publish-control/publication_runtime.py`,source=>{
  source=py(source,{MAX_OBJECT:h.publicationObjectBytes,MAX_FILE:h.publicationArtifactFileBytes,MAX_TOTAL:h.publicationArtifactTotalBytes,MAX_PROBE_BODY:h.bufferedResponseBytes});
  source=replaceNumber(source,'len\\(a\\["files"\\]\\) <= ','(?=, "Artifact file limit"\\))',h.publicationArtifactFiles);
  return replaceNumber(source,'const bufferedMax=',';',h.bufferedResponseBytes);
});
project(`${host}/publish-control/hosted_application_http.py`,source=>{
  source=py(source,{MAX_BODY:h.bufferedRequestBytes,MAX_RESPONSE:h.bufferedResponseBytes,MAX_HEADERS:h.headerBytes,MAX_FRAME:h.frameBytes,STREAM_CHUNK:h.streamChunkBytes,STREAM_BODY:h.streamRequestBytes,STREAM_RESPONSE:h.streamResponseBytes,STREAM_SECONDS:h.streamSeconds,STREAM_IDLE:h.streamIdleSeconds,WS_SECONDS:h.websocketSeconds,WS_IDLE:h.websocketIdleSeconds,WS_BYTES:h.websocketBytes});
  for(const [key,value] of Object.entries({maxFrame:h.frameBytes,maxBody:h.bufferedRequestBytes,maxResponse:h.bufferedResponseBytes,maxHeaders:h.headerBytes}))source=replaceNumber(source,`\\b${key}=`,'(?=[,;])',value,key==='maxHeaders'?2:1);
  source=replaceNumber(source,'\\(size\\+=k\\.length\\+v\\.length\\)>','(?=\\))',h.headerBytes,2);
  return source;
});
project('apps/runner/thumbnail-renderer/render.py',source=>replaceNumber(py(source,{MAX_REPLY:r.responseFrameBytes,MAX_JPEG:r.projectThumbnailJpegBytes,MAX_COMPILED_ASSET:r.compiledAssetBytes,COMPILED_ASSET_CHUNK:r.compiledAssetChunkBytes,CHECK_TIMEOUT_MS:timing.renderer.checkTimeoutMs,STATEFUL_ASSERTION_LIMIT_SECONDS:timing.renderer.statefulAssertionSeconds,VERIFICATION_BASE_SECONDS:timing.renderer.verificationBaseSeconds,VERIFICATION_STEP_SECONDS:timing.renderer.verificationStepSeconds,PRE_HANDSHAKE_ALARM_SECONDS:timing.renderer.preHandshakeAlarmSeconds,DEBUG_ALARM_SECONDS:timing.renderer.debugAlarmSeconds}),'if len\\(body\\) > ',':',r.statefulRequestBodyBytes));
project(`${host}/ingress-signer/preview-edge-contract.mjs`,source=>replaceNumber(source,'export const MAX_BODY[ \\t]*=[ \\t]*',';',h.previewRequestBytes));
project(`${host}/ingress-signer/signer-core.mjs`,source=>replaceNumber(source,'^const THUMBNAIL_UPSTREAM_IDLE_MS[ \\t]*=[ \\t]*',';',timing.thumbnail.ingressIdleMs));
if(changes.length&&args[0]==='--check'){
  for(const row of changes)console.error('CANONICAL_POLICY_DRIFT '+row.path);
  process.exitCode=1;
}else{
  for(const row of changes){writeFileSync(row.target,row.after);console.log('PROJECTED '+row.path);}
  // The existing Pages generator owns the complete assembled template.
  const pages=resolve(root,`${host}/cloudflare-edge/pages_preview_package.py`);
  if(args[0]==='--write')execFileSync('python3',['-B',pages,'sync-runtime-template'],{stdio:'inherit'});
  execFileSync('python3',['-B',pages,'check-runtime-template'],{stdio:'inherit'});
  console.log('ZOEBUILD_RESOURCE_CONSUMERS=PASS');
}
