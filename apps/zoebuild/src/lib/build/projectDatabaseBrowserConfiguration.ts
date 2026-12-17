import {closeSync,constants,fstatSync,openSync,readFileSync} from "node:fs";
import {X509Certificate} from "node:crypto";
import {isIP} from "node:net";
import {checkServerIdentity} from "node:tls";
import type {RequestOptions} from "node:https";
/** As in the existing Fly receiver: use the stable Compose service alias,
 * but authenticate the enrolled private IP certificate and HTTP Host.
 * Never route the editor through the host-published Runner port. */
export function databaseBrowserTlsOptions(url:URL,ca:Buffer):RequestOptions {
 const [a,b]=url.hostname.split(".").map(Number);
 if(isIP(url.hostname)!==4||!(a===10||a===172&&b>=16&&b<=31||a===192&&b===168)||url.href!==`https://${url.hostname}:33004/api/internal/build/preview-source-authority`)throw Error("DATABASE_BROWSER_NOT_CONFIGURED");
 return {hostname:"zoebuild-private-authority",family:4,port:33004,path:url.pathname,ca,rejectUnauthorized:true,minVersion:"TLSv1.2",agent:false,checkServerIdentity:(_name,cert)=>checkServerIdentity(url.hostname,cert),headers:{host:url.host}};
}
const path="/home/node/.zoeskoul/secrets/zoebuild-database-browser.json";
type Configuration={secret:string;url:string;caB64:string};
export function parseDatabaseBrowserConfiguration(value:unknown):Configuration|null {
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="caB64,secret,url")return null;
 const {secret,url,caB64}=value as Record<string,unknown>;
 if(typeof secret!=="string"||! /^[a-f0-9]{64}$/.test(secret)||typeof url!=="string"||typeof caB64!=="string"||caB64.length>3800)return null;
 try{const u=new URL(url),[a,b]=u.hostname.split(".").map(Number);if(isIP(u.hostname)!==4||!(a===10||a===172&&b>=16&&b<=31||a===192&&b===168)||url!==`https://${u.hostname}:33004/api/internal/build/preview-source-authority`)return null;
 const ca=Buffer.from(caB64,"base64");if(ca.toString("base64")!==caB64||!new X509Certificate(ca).ca)return null;
 return {secret,url,caB64};}catch{return null;}
}
export function databaseBrowserConfiguration(env:Readonly<Record<string,string|undefined>>=process.env):Configuration|null {
 if(env.NODE_ENV!=="production")return {secret:env.ZOEBUILD_DATABASE_BROWSER_SECRET??"",url:env.ZOEBUILD_DATABASE_BROWSER_URL??"",caB64:env.ZOEBUILD_DATABASE_BROWSER_CA_B64??""};
 if(env.ZOEBUILD_DATABASE_BROWSER_SECRET||env.ZOEBUILD_DATABASE_BROWSER_URL||env.ZOEBUILD_DATABASE_BROWSER_CA_B64)return null;
 let fd:number|undefined;
 try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const s=fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o600||s.size<1||s.size>4096)return null;
 const raw=readFileSync(fd,"utf8");return Buffer.byteLength(raw)<=4096?parseDatabaseBrowserConfiguration(JSON.parse(raw)):null;
 }catch{return null;}finally{if(fd!==undefined)closeSync(fd);}
}
