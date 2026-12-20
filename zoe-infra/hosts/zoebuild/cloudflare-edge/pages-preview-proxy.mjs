// One Cloudflare Pages function per exact public project hostname.
// Application code continues to execute in the existing Docker Runner.
import {previewFetch} from './preview-worker.mjs';
const PROBE='/_zoebuild_internal/preview-transport-probe/v1';
const deny=status=>new Response('Preview transport unavailable.',{status,headers:{'cache-control':'private, no-store','content-type':'text/plain; charset=utf-8'}});
export async function pagesPreviewFetch(request,env,config,fetchOrigin=fetch){
 const u=new URL(request.url);
 if(!config||!['canary','application'].includes(config.mode)||typeof config.host!=='string'||!config.host.endsWith('.pages.dev')||u.hostname!==config.host)return deny(421);
 if(config.mode==='canary'&&u.pathname!==PROBE)return deny(421);
 if(u.pathname===PROBE&&(request.method!=='GET'||!/^\?nonce=[a-f0-9]{32}$/.test(u.search)||request.body||request.headers.has('cookie')||request.headers.has('authorization')||request.headers.has('expect')||request.headers.has('transfer-encoding')||![null,'0'].includes(request.headers.get('content-length'))))return deny(400);
 return previewFetch(request,{PREVIEW_DOMAIN:'pages.dev',PREVIEW_ORIGIN_HOST:config.originHost,PREVIEW_EDGE_SECRET:env.PREVIEW_EDGE_SECRET},fetchOrigin);
}
