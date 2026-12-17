// Shared transport shape only. Next's existing native origin + durable grant
// contract remains authoritative for project ownership and PSL isolation.
export const EDGE_AUTH = 'x-zoebuild-cloudflare-preview-auth';
export const EDGE_HOST = 'x-zoebuild-cloudflare-preview-host';
export const EDGE_IP = 'x-zoebuild-cloudflare-preview-ip';
export const MAX_BODY = 256 * 1024;
export const METHODS = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function validDomain(value) {
  return typeof value === 'string' && value.length <= 253 && value.split('.').length >= 2 &&
    value.split('.').every(label => LABEL.test(label) && !label.startsWith('xn--')) &&
    !/^\d+(?:\.\d+)+$/.test(value);
}
export function validatePreviewEdgeConfig({domain,originHost,secret}) {
  if(!validDomain(domain)||!validDomain(originHost)||originHost===domain||originHost.endsWith('.'+domain)||
      domain.endsWith('.'+originHost)||typeof secret!=='string'||!(/^[a-f0-9]{64}$/).test(secret))
    throw Error('INVALID_CLOUDFLARE_PREVIEW_EDGE_CONFIG');
  return Object.freeze({domain,originHost,secret});
}
export function previewHostIdentity(host,domain) {
  if(typeof host!=='string'||!host.endsWith('.'+domain))return null;
  const match=/^p-([a-z2-7]{2,50})-([a-f0-9]{10})$/.exec(host.slice(0,-domain.length-1));
  if(!match)return null;
  let bits=0,value=0;const bytes=[];
  for(const ch of match[1]){
    value=(value<<5)|BASE32.indexOf(ch);bits+=5;
    if(bits>=8){bytes.push((value>>>(bits-8))&255);bits-=8;value&=(1<<bits)-1;}
  }
  if(value!==0||Math.ceil(bytes.length*8/5)!==match[1].length)return null;
  try{
    const id=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes));
    return /^[A-Za-z0-9_-]{1,31}$/.test(id)?{id,checksum:match[2]}:null;
  }catch{return null;}
}
export function allowedTarget(path) {
  // The native gateway separately validates application paths and reserved routes.
  return typeof path==='string'&&path.length<=4096&&path.startsWith('/')&&!path.startsWith('//')&&
    !/[#\r\n\\\u0000-\u001f\u007f]/.test(path)&&path.split('?')[0]!=='/_zoebuild_internal/health';
}
const HOP=new Set(['host','connection','proxy-connection','keep-alive','upgrade','te','trailer','transfer-encoding','proxy-authenticate','proxy-authorization','content-length','expect','forwarded','authorization','x-real-ip','true-client-ip','x-runner-secret','x-actor-key']);
export function strippedPreviewHeader(name,nominated=new Set()) {
  return HOP.has(name)||nominated.has(name)||name.startsWith('x-forwarded-')||name.startsWith('x-zoebuild-')||name.startsWith('cf-')||name.startsWith('fly-');
}
