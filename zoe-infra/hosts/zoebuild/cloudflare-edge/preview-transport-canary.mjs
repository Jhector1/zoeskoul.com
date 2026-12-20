// Separate route-free candidate: do not change the reviewed, hash-pinned
// publication Worker, or accidentally serve customer application traffic.
import {previewFetch} from './preview-worker.mjs';
export const PREVIEW_PROBE_PATH='/_zoebuild_internal/preview-transport-probe/v1';
const error=status=>new Response('Preview transport unavailable.',{status,headers:{'cache-control':'private, no-store','content-type':'text/plain; charset=utf-8'}});
export async function previewCanaryFetch(request,env,fetchOrigin=fetch){
  if(env.PREVIEW_ROUTING_MODE!=='transport-canary-v1'||typeof env.PREVIEW_EXACT_HOST!=='string'||!env.PREVIEW_EXACT_HOST)return error(503);
  const url=new URL(request.url);
  if(url.hostname!==env.PREVIEW_EXACT_HOST||url.pathname!==PREVIEW_PROBE_PATH)return error(421);
  if(request.method!=='GET'||!/^\?nonce=[a-f0-9]{32}$/.test(url.search)||request.body||request.headers.has('cookie')||request.headers.has('authorization')||request.headers.has('expect')||request.headers.has('transfer-encoding')||![null,'0'].includes(request.headers.get('content-length')))return error(400);
  return previewFetch(request,env,fetchOrigin);
}
export default {fetch(request,env){return previewCanaryFetch(request,env);}};
