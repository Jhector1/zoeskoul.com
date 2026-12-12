import "server-only";
import {isIP} from "node:net";

type Env=Readonly<Record<string,string|undefined>>;
export type StandaloneDatabaseTransport=Readonly<{host:string;port:number;caPem:string}>;
/** Only server configuration can choose the application cluster endpoint. In
 * production the Web host connects over a private IPv4 network; the Runner
 * retains its existing loopback relay on the SAME port. TLS must authenticate
 * both addresses. The existing cluster ID and resource checks still apply. */
export function configuredStandaloneDatabaseTransport(env:Env):StandaloneDatabaseTransport|null {
 const host=env.ZOEBUILD_APP_DB_ADMIN_HOST??"",rawPort=env.ZOEBUILD_APP_DB_ADMIN_PORT??"",encoded=env.ZOEBUILD_APP_DB_ADMIN_CA_B64??"";
 const port=Number(rawPort);
 if(!/^[1-9][0-9]{0,4}$/.test(rawPort)||!Number.isSafeInteger(port)||port>65535||!encoded||encoded.length>180000||! /^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return null;
 if(env.NODE_ENV==="production"){
  if(isIP(host)!==4)return null;
  const [a,b=0]=host.split(".").map(Number);
  if(!(a===10||a===172&&b>=16&&b<=31||a===192&&b===168))return null;
 }else if((env.NODE_ENV!=="development"&&env.NODE_ENV!=="test")||host!=="127.0.0.1")return null;
 const ca=Buffer.from(encoded,"base64");
 if(ca.toString("base64")!==encoded)return null;
 const caPem=ca.toString("utf8");
 if(!caPem.includes("-----BEGIN CERTIFICATE-----")||caPem.length>128*1024)return null;
 return {host,port,caPem};
}
