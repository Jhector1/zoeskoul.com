import {createHash} from "node:crypto";
import {publicPreviewIsolationAllowed} from "./reactPreviewPublicSuffix";

const CONFIG_ERROR="INVALID_NATIVE_PREVIEW_ORIGIN_CONFIGURATION";
const PROJECT=/^[A-Za-z0-9_-]{1,128}$/;
const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BASE32="abcdefghijklmnopqrstuvwxyz234567";

export type NativePreviewOriginConfig=Readonly<{
  editorOrigin:string;
  previewOrigin:string;
  previewDomain:string;
  provider:"managed-domain"|"fly"|"cloudflare-pages";
}>;
export type NativePreviewEditorConfig=Readonly<{editorOrigin:string}>;

function cleanHttpsOrigin(value:unknown,allowLocalSuffix=false):URL {
  if(typeof value!=="string"||value!==value.trim()||value.length>300||
      !/^https:\/\/[a-z0-9.-]+\/?$/.test(value))throw new Error(CONFIG_ERROR);
  const parsed=new URL(value);
  if(parsed.protocol!=="https:"||parsed.username||parsed.password||parsed.port||
      parsed.pathname!=="/"||parsed.search||parsed.hash||parsed.hostname.endsWith("."))
    throw new Error(CONFIG_ERROR);
  const labels=parsed.hostname.split(".");
  if(parsed.hostname.length>253||(labels.length<2&&!(allowLocalSuffix&&parsed.hostname==="localhost"))||labels.some(label=>!LABEL.test(label)||label.startsWith("xn--")))
    throw new Error(CONFIG_ERROR);
  return parsed;
}

// Synthetic nonproduction fixture domains retain the conservative separation check.
// Production instead requires the exact PSL private boundary below.
function registrableBoundary(host:string):string {
  const labels=host.split(".");
  return labels.slice(-2).join(".");
}

/** The editor is an independent control plane. A missing or not-yet-admitted
 * application origin must disable native preview, not take the editor down. */
export function resolveNativePreviewEditorConfig(env:Readonly<Record<string,string|undefined>>=process.env):NativePreviewEditorConfig {
  const editor=cleanHttpsOrigin(env.ZOEBUILD_EDITOR_ORIGIN);
  if(editor.hostname.endsWith(".localhost")&&
      ((env.NODE_ENV!=="development"&&env.NODE_ENV!=="test")||editor.origin!=="https://zoebuild-editor.localhost"))
    throw new Error(CONFIG_ERROR);
  return Object.freeze({editorOrigin:editor.origin});
}

export function resolveNativePreviewOriginConfig(env:Readonly<Record<string,string|undefined>>=process.env):NativePreviewOriginConfig {
  const editorConfig=resolveNativePreviewEditorConfig(env);
  const editor=new URL(editorConfig.editorOrigin);
  const local=env.ZOEBUILD_APPLICATION_PREVIEW_ORIGIN==="https://localhost";
  const preview=cleanHttpsOrigin(env.ZOEBUILD_APPLICATION_PREVIEW_ORIGIN,local);
  const provider=env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER??"managed-domain";
  if(provider!=="managed-domain"&&provider!=="fly"&&provider!=="cloudflare-pages")throw new Error(CONFIG_ERROR);
  if((provider==="fly")!==(preview.hostname==="fly.dev")||(provider==="cloudflare-pages")!==(preview.hostname==="pages.dev"))throw new Error(CONFIG_ERROR);
  if(local){
    if(env.NODE_ENV!=="development"&&env.NODE_ENV!=="test"||editor.origin!=="https://zoebuild-editor.localhost")throw new Error(CONFIG_ERROR);
    return Object.freeze({editorOrigin:editor.origin,previewOrigin:preview.origin,previewDomain:preview.hostname,provider});
  }
  if(editor.hostname.endsWith(".localhost")||preview.hostname.endsWith(".localhost"))throw new Error(CONFIG_ERROR);
  if(env.NODE_ENV==="production"&&!publicPreviewIsolationAllowed(editor.hostname,preview.hostname))throw new Error("NATIVE_PREVIEW_PUBLIC_SUFFIX_BOUNDARY_REQUIRED");
  if(editor.origin===preview.origin||(env.NODE_ENV!=="production"&&registrableBoundary(editor.hostname)===registrableBoundary(preview.hostname)))
    throw new Error(CONFIG_ERROR);
  return Object.freeze({editorOrigin:editor.origin,previewOrigin:preview.origin,previewDomain:preview.hostname,provider});
}

export function tryResolveNativePreviewOriginConfig(env:Readonly<Record<string,string|undefined>>=process.env):NativePreviewOriginConfig|null {
  try{return resolveNativePreviewOriginConfig(env);}catch{return null;}
}

function encodeBase32(bytes:Uint8Array):string {
  let bits=0,value=0,result="";
  for(const byte of bytes){
    value=(value<<8)|byte;bits+=8;
    while(bits>=5){result+=BASE32[(value>>>(bits-5))&31];bits-=5;}
    value&=bits===0?0:(1<<bits)-1;
  }
  if(bits)result+=BASE32[(value<<(5-bits))&31];
  return result;
}
function decodeBase32(value:string):Uint8Array {
  let bits=0,buffer=0;const out:number[]=[];
  for(const character of value){const digit=BASE32.indexOf(character);if(digit<0)throw new Error("INVALID_NATIVE_PREVIEW_HOST");
    buffer=(buffer<<5)|digit;bits+=5;if(bits>=8){out.push((buffer>>>(bits-8))&255);bits-=8;buffer&=bits===0?0:(1<<bits)-1;}}
  if(bits&&((buffer&((1<<bits)-1))!==0))throw new Error("INVALID_NATIVE_PREVIEW_HOST");
  return Uint8Array.from(out);
}

/** Reversible, DNS-case-insensitive project identity with a checksum. The
 * checksum rejects non-canonical encodings and accidental host collisions. */
export function nativePreviewProjectLabel(buildProjectId:string):string {
  if(!PROJECT.test(buildProjectId))throw new Error("INVALID_NATIVE_PREVIEW_PROJECT");
  const encoded=encodeBase32(Buffer.from(buildProjectId,"utf8"));
  const checksum=createHash("sha256").update(buildProjectId,"utf8").digest("hex").slice(0,10);
  const label=`p-${encoded}-${checksum}`;
  if(label.length>63)throw new Error("INVALID_NATIVE_PREVIEW_PROJECT");
  return label;
}

export function nativePreviewProjectIdFromLabel(label:string):string|null {
  const match=/^p-([a-z2-7]{2,50})-([a-f0-9]{10})$/.exec(label);
  if(!match)return null;
  try {
    const project=new TextDecoder("utf-8",{fatal:true}).decode(decodeBase32(match[1]!));
    return PROJECT.test(project)&&nativePreviewProjectLabel(project)===label?project:null;
  } catch{return null;}
}

export function nativePreviewApplicationOrigin(buildProjectId:string,config=resolveNativePreviewOriginConfig()):string {
  return `https://${nativePreviewProjectLabel(buildProjectId)}.${config.previewDomain}`;
}

export function nativePreviewProjectFromHost(host:string,config=resolveNativePreviewOriginConfig()):string|null {
  if(typeof host!=="string"||host!==host.toLowerCase()||host.includes(":")||host.endsWith("."))return null;
  const suffix=`.${config.previewDomain}`;
  if(!host.endsWith(suffix))return null;
  const label=host.slice(0,-suffix.length);
  if(!label||label.includes("."))return null;
  return nativePreviewProjectIdFromLabel(label);
}

function canonicalIngressHost(input:Readonly<{host:string|null;forwardedHost:string|null;forwardedProto:string|null}>):string {
  const host=input.host;
  if(!host||host!==host.toLowerCase()||host.includes(":")||host.endsWith(".")||
      input.forwardedHost!==null&&input.forwardedHost!==host||
      input.forwardedProto!==null&&input.forwardedProto!=="https")throw new Error("INVALID_NATIVE_PREVIEW_INGRESS");
  return host;
}

export function isNativePreviewEditorIngress(input:Readonly<{
  host:string|null;forwardedHost:string|null;forwardedProto:string|null;
}>,config:NativePreviewEditorConfig=resolveNativePreviewEditorConfig()):boolean {
  return canonicalIngressHost(input)===new URL(config.editorOrigin).hostname;
}

export function assertNativePreviewIngressHeaders(input:Readonly<{
  host:string|null;forwardedHost:string|null;forwardedProto:string|null;
}>,config=resolveNativePreviewOriginConfig()):Readonly<{kind:"editor"}|{kind:"preview";buildProjectId:string}> {
  const host=canonicalIngressHost(input);
  if(host===new URL(config.editorOrigin).hostname)return {kind:"editor"};
  const buildProjectId=nativePreviewProjectFromHost(host,config);
  if(!buildProjectId)throw new Error("INVALID_NATIVE_PREVIEW_INGRESS");
  return {kind:"preview",buildProjectId};
}


/** Private Runner callback uses a fixed, configured internal authority host.
 * It can reach only the existing independently authenticated POST endpoint.
 * In particular, a preview hostname can never become an authority host. */
export function isNativePreviewPrivateAuthority(input:Readonly<{
  host:string|null;forwardedHost:string|null;forwardedProto:string|null;pathname:string;method:string;
}>,config:NativePreviewEditorConfig&Partial<Pick<NativePreviewOriginConfig,"previewDomain">>=resolveNativePreviewOriginConfig(),env:Readonly<Record<string,string|undefined>>=process.env):boolean {
  const host=env.ZOEBUILD_INTERNAL_AUTHORITY_HOST;
  if(!host||!/^([a-z0-9][a-z0-9.-]*)(?::[1-9][0-9]{0,4})?$/.test(host))return false;
  let parsed:URL;try{parsed=new URL(`http://${host}`);}catch{return false;}
  if(parsed.host!==host||parsed.hostname===new URL(config.editorOrigin).hostname||
    config.previewDomain!==undefined&&(parsed.hostname===config.previewDomain||parsed.hostname.endsWith(`.${config.previewDomain}`)))return false;
  return input.host===host&&(input.forwardedHost===null||input.forwardedHost===host)&&
    (input.forwardedProto===null||input.forwardedProto==="http")&&
    input.method==="POST"&&input.pathname==="/api/internal/build/preview-source-authority";
}
