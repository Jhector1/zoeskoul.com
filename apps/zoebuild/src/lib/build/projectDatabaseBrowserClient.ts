import "server-only";
import {request as httpsRequest} from "node:https";
import {isIP} from "node:net";
import {databaseBrowserConfiguration,databaseBrowserTlsOptions} from "./projectDatabaseBrowserConfiguration";
import {DATABASE_BROWSER_MAX_RESPONSE,parseDatabaseBrowserScope,isDatabaseMutation,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";
/** Only operator-owned private TLS endpoint, never a browser URL or shared
 * Runner credential. No redirects, insecure TLS, or public fallback. */
export function requestProjectDatabaseBrowser(input:unknown,env:Readonly<Record<string,string|undefined>>=process.env):Promise<DatabaseBrowserResult>{
 const scope=parseDatabaseBrowserScope(input),configuration=databaseBrowserConfiguration(env),secret=configuration?.secret??"",encoded=configuration?.caB64??"";
 let url:URL;try{url=new URL(configuration?.url??"");}catch{throw Error("DATABASE_BROWSER_NOT_CONFIGURED");}
 const [a,b]=url.hostname.split(".").map(Number);
 if(!scope||! /^[a-f0-9]{64}$/.test(secret)||secret===env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET||secret===env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET||url.protocol!=="https:"||isIP(url.hostname)!==4||!(a===10||a===172&&b>=16&&b<=31||a===192&&b===168)||url.port!=="33004"||url.pathname!=="/api/internal/build/preview-source-authority"||url.username||url.password||url.search||url.hash||encoded.length>180000||! /^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw Error("DATABASE_BROWSER_NOT_CONFIGURED");
 const ca=Buffer.from(encoded,"base64");if(ca.toString("base64")!==encoded||!ca.toString().includes("-----BEGIN CERTIFICATE-----"))throw Error("DATABASE_BROWSER_NOT_CONFIGURED");
 const body=JSON.stringify(isDatabaseMutation(scope.request)?{databaseBrowserEdit:scope}:{databaseBrowser:scope});
 if(Buffer.byteLength(body)>4096)throw Error("DATABASE_BROWSER_INVALID");
 const transport=databaseBrowserTlsOptions(url,ca);
 return new Promise((resolve,reject)=>{
  const request=httpsRequest({...transport,method:"POST",headers:{...transport.headers,"content-type":"application/json","content-length":Buffer.byteLength(body),"x-zoebuild-database-browser-authority":secret},signal:AbortSignal.timeout(30_000)},response=>{
   if(response.statusCode!==200||response.headers["x-zoe-runner-authority"]!=="standalone-v1"||response.headers["content-type"]!=="application/json"){console.warn("[zoebuild database browser transport]",{stage:"authority-response",status:response.statusCode??null});response.destroy();reject(Error("DATABASE_BROWSER_UNAVAILABLE"));return;}
   const chunks:Buffer[]=[];let bytes=0;
   response.on("data",(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>DATABASE_BROWSER_MAX_RESPONSE){response.destroy(Error("DATABASE_BROWSER_RESPONSE_LIMIT"));return;}chunks.push(chunk);});
   response.on("error",reject);response.on("aborted",()=>reject(Error("DATABASE_BROWSER_UNAVAILABLE")));
   response.on("end",()=>{try{const value=JSON.parse(Buffer.concat(chunks).toString("utf8"));if(value?.ok!==true||!value.result||value.result.kind!==scope.request.action||(scope.environment==="production"&&[...(scope.commandPreparation===true?[]:["target"]),...(scope.editMode===true?[]:["editing","inserting"])].some(key=>Object.hasOwn(value.result,key)))||(scope.request.action==="rows"&&(value.result.table!==scope.request.table||value.result.offset!==scope.request.offset))||(isDatabaseMutation(scope.request)&&typeof (scope.request.action==="update"?value.result.updated:value.result.changed)!=="boolean"))throw Error("DATABASE_BROWSER_UNAVAILABLE");resolve(value.result);}catch{reject(Error("DATABASE_BROWSER_UNAVAILABLE"));}});
  });request.on("error",error=>{console.warn("[zoebuild database browser transport]",{stage:"private-tls-request"});reject(error);});request.end(body);
 });
}
