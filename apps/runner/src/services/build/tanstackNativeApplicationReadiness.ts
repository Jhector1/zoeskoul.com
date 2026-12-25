import { ZOEBUILD_TIMING } from "@zoeskoul/build-executor-contracts";
import { performance } from "node:perf_hooks";
import { fetchNativeApplicationHttpInsideSandbox, TanstackPreviewTransportError } from "./tanstackPreviewDockerTransport.js";
import { normalizeNativeApplicationPath } from "./tanstackNativeApplicationHttp.js";

/** Shared, credential-free SSR probe for an already authorized exact container.
 * A listener or redirect alone is not readiness. Follow only bounded same-origin
 * GET redirects, never external destinations, cookies or platform endpoints. */
export async function probeNativeApplicationReadiness(containerId:string,host:string,
  readinessBudgetMs:number=ZOEBUILD_TIMING.nativeHttp.executionMs, transport=fetchNativeApplicationHttpInsideSandbox){
  const origin=`https://${host}`;
  const deadline=performance.now()+readinessBudgetMs;
  let path="/";
  const visited=new Set<string>();
  for(let redirects=0;;redirects++){
    const remaining=Math.floor(deadline-performance.now());
    if(remaining<1)throw new TanstackPreviewTransportError("deadline");
    visited.add(path);
    const response=await transport(containerId,{operation:"native-application-http",method:"GET",path,
      accept:"text/html",contentType:"",cookie:"",range:"",host,origin,serverFn:false,bodyBase64:""},
      {purpose:"readiness",readinessBudgetMs:remaining});
    if(performance.now()>=deadline)throw new TanstackPreviewTransportError("deadline");
    if(![301,302,303,307,308].includes(response.status)||redirects>=3)return response;
    const location=response.headers.location;
    if(!location)return response;
    let next:string;
    try{
      const target=new URL(location,origin+path);
      if(target.origin!==origin||target.username||target.password)return response;
      next=normalizeNativeApplicationPath(target.pathname+target.search);
    }catch{return response;}
    if(visited.has(next))return response;
    path=next;
  }
}
