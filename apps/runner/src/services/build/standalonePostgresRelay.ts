import {PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS,PUBLICATION_RUNTIME_AUTHORITY_HANDSHAKE_MS} from "./publicationRuntimeAuthorityBudget.js";
import { promises as fs } from "node:fs";
import { createServer, createConnection, isIP, type Socket } from "node:net";
import { connect as tlsConnect, checkServerIdentity, type TLSSocket } from "node:tls";
import path from "node:path";
import { TextDecoder } from "node:util";

/** Server-owned, expiring PostgreSQL transport. No app-selected destinations,
 * admin credentials, SQL rewriting or HTTP proxy. A future Runner lease must
 * mount only this private directory read-only into the intended sandbox. */
export const APP_DATABASE_SOCKET_MOUNT = "/run/zoe-app-db";
const SOCKET_FILE = ".s.PGSQL.5432";
const STARTUP_LIMIT = 8192;
const CONNECTION_LIMIT = 8;
const HANDSHAKE_MS = 5000;
const MAX_LEASE_MS = 15 * 60_000;
const RENEWAL_OUTAGE_MS = 15_000;
export type PostgresRelayTarget = Readonly<{host: string; port: number; caPem: string; database: string; username: string; purpose: "runtime" | "migration"; transport?: "private-unix" | "hosted-private-unix"}>;
export class PostgresRelayFault extends Error { constructor(readonly code: string) { super(code); this.name = "PostgresRelayFault"; } }
function requireThat(value: unknown, code = "APP_DATABASE_RELAY_DENIED"): asserts value { if (!value) throw new PostgresRelayFault(code); }
function validScope(target: Pick<PostgresRelayTarget,"database"|"username"|"purpose">) {
  return /^zb_[a-f0-9]{40}$/.test(target.database) && (target.purpose === "runtime" || target.purpose === "migration") && target.username === target.database + (target.purpose === "runtime" ? "_r" : "_m");
}
/** Parse the actual PostgreSQL v3 StartupMessage before any upstream dial.
 * SSL/GSS negotiation, cancellation, replication, duplicate keys and options
 * are not admitted in this initial private Unix-socket transport. */
export function assertPostgresRelayStartup(packet: Buffer, target: Pick<PostgresRelayTarget,"database"|"username"|"purpose">): void {
  requireThat(validScope(target) && packet.length >= 9 && packet.length <= STARTUP_LIMIT && packet.readUInt32BE(0) === packet.length && packet.readUInt32BE(4) === 196608);
  let fields: string[];
  try { fields = new TextDecoder("utf-8", {fatal:true}).decode(packet.subarray(8)).split("\0"); }
  catch { throw new PostgresRelayFault("APP_DATABASE_RELAY_DENIED"); }
  requireThat(fields.length >= 6 && fields.pop() === "" && fields.pop() === "" && fields.length % 2 === 0);
  const parsed = new Map<string,string>();
  for (let i=0;i<fields.length;i+=2) {
    const key=fields[i]!, value=fields[i+1]!;
    requireThat(["user","database","application_name","client_encoding"].includes(key) && !parsed.has(key) && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value));
    parsed.set(key,value);
  }
  requireThat(parsed.get("user")===target.username && parsed.get("database")===target.database);
}

/** Only the trusted runtime launcher should consume this value. Never return
 * it in a public receipt, send it to the model, or put it in source. No
 * fallback to the platform URL. The private socket is deliberately local-only;
 * the relay independently verifies upstream TLS, not the app process. */
export function standalonePostgresSocketUrl(target: Pick<PostgresRelayTarget,"database"|"username"|"purpose">, password: string, socketDirectory = APP_DATABASE_SOCKET_MOUNT): string {
  requireThat(validScope(target) && /^[a-f0-9]{64}$/.test(password) && path.isAbsolute(socketDirectory) && !/[\x00-\x1f\x7f]/.test(socketDirectory));
  const url=new URL(`postgresql://${target.username}:${password}@localhost:5432/${target.database}`);
  url.searchParams.set("host",socketDirectory);
  url.searchParams.set("sslmode","disable");
  return url.toString();
}

function readExact(socket: Socket, size: number): Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{socket.off("readable",read);socket.off("error",fail);socket.off("end",fail);socket.off("close",fail);};
    const fail=()=>{cleanup();reject(new PostgresRelayFault("APP_DATABASE_RELAY_TRANSPORT"));};
    const read=()=>{const data:unknown=socket.read(size);if(Buffer.isBuffer(data)){cleanup();if(data.length===size)resolve(data);else reject(new PostgresRelayFault("APP_DATABASE_RELAY_TRANSPORT"));}};
    socket.on("readable",read);socket.once("error",fail);socket.once("end",fail);socket.once("close",fail);
    if(socket.destroyed)fail();else read();
  });
}
function waitFor(socket: Socket, event: "connect" | "secureConnect"): Promise<void> {
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{socket.off(event,ok);socket.off("error",fail);socket.off("close",fail);};
    const ok=()=>{cleanup();resolve();};
    const fail=()=>{cleanup();reject(new PostgresRelayFault("APP_DATABASE_RELAY_TRANSPORT"));};
    socket.once(event,ok);socket.once("error",fail);socket.once("close",fail);
    if(socket.destroyed)fail();
  });
}

/** Development SSH stream-local forwarding terminates in a separate,
 * operator-created directory. Neither this upstream socket nor its parent is
 * mounted into the app. A replaced socket requires a fresh authorized lease.
 * The host field remains the verified upstream certificate identity. */
async function pinPrivateUpstream(root: string) {
  const parent = path.dirname(root);
  const directory = path.join(parent, ".zb-db-upstream");
  const socket = path.join(directory, "postgres.sock");
  async function inspect() {
    const [p,d,s] = await Promise.all([fs.lstat(parent),fs.lstat(directory),fs.lstat(socket)]);
    const owned = (i: typeof p) => i.uid === process.getuid?.() && i.gid === process.getgid?.();
    requireThat(await fs.realpath(parent) === parent && await fs.realpath(directory) === directory && await fs.realpath(socket) === socket && p.isDirectory() && owned(p) && (p.mode & 0o007) === 0 && d.isDirectory() && owned(d) && (d.mode & 0o7777) === 0o700 && s.isSocket() && owned(s) && (s.mode & 0o7777) === 0o600 && Buffer.byteLength(socket) < 100, "APP_DATABASE_UPSTREAM_SOCKET_INVALID");
    return [p.dev,p.ino,d.dev,d.ino,s.dev,s.ino].join(":");
  }
  const readIdentity = async () => {
    try { return await inspect(); }
    catch { throw new PostgresRelayFault("APP_DATABASE_UPSTREAM_SOCKET_INVALID"); }
  };
  const identity = await readIdentity();
  return Object.freeze({socket, async verify() {
    requireThat(await readIdentity() === identity, "APP_DATABASE_UPSTREAM_SOCKET_CHANGED");
  }});
}

/** A private directory created beneath a trusted, service-owned socket root.
 * Socket grants are scoped to the dedicated executor group, not world-writable.
 * Do not place the root inside the generated application's writable workspace.
 * The caller owns lease journaling, mount identity and lifecycle reconciliation. */
export async function openStandalonePostgresRelay(input: Readonly<{
  root: string; target: PostgresRelayTarget; leaseMs: number;
  authorize: () => Promise<boolean>;
  renewOnAuthorization?: boolean;
  publicationRuntime?:true;
}>): Promise<Readonly<{directory:string; isOpen:()=>boolean; isAvailable:()=>boolean; suspendForRevision:()=>boolean; resumeAfterRevision:()=>Promise<boolean>; close:()=>Promise<void>}>> {
  const target=Object.freeze({...input.target});
  // Pin a numeric address, not an app-selected hostname or DNS resolution.
  requireThat(validScope(target) && isIP(target.host)!==0 && Number.isInteger(target.port) && target.port>0 && target.port<=65535 && typeof target.caPem==="string" && target.caPem.includes("-----BEGIN CERTIFICATE-----") && target.caPem.length<=128*1024 && Number.isSafeInteger(input.leaseMs) && input.leaseMs>0 && input.leaseMs<=MAX_LEASE_MS && typeof input.authorize==="function");
  const hostedUnix=target.transport === "hosted-private-unix";
  const [a,b=0]=target.host.split(".").map(Number);
  const hostedAddress=target.host==="127.0.0.1"||isIP(target.host)===4&&(a===10||a===172&&b>=16&&b<=31||a===192&&b===168);
  requireThat(target.transport === undefined || (target.transport === "private-unix" && target.host === "127.0.0.1") || hostedUnix&&hostedAddress&&target.purpose==="runtime", "APP_DATABASE_UPSTREAM_TRANSPORT_INVALID");
  // Only trusted private runtime callers may opt into renewal. The existing
  // development sandbox or hosted controller must bind the exact scope.
  const renewable=input.renewOnAuthorization===true;
  requireThat(input.renewOnAuthorization===undefined||typeof input.renewOnAuthorization==="boolean");
  requireThat(!renewable||(target.purpose==="runtime"&&(target.transport==="private-unix"||hostedUnix)),"APP_DATABASE_RELAY_RENEWAL_DENIED");
  const publicationRuntime=input.publicationRuntime===true;
  const publicationExpiresAt=performance.now()+input.leaseMs;
  requireThat(input.publicationRuntime===undefined||publicationRuntime&&target.purpose==="runtime"&&target.transport==="private-unix"&&!renewable,"APP_DATABASE_RELAY_PUBLICATION_POLICY_DENIED");
  const root=path.resolve(input.root);
  const info=await fs.lstat(root);
  requireThat(await fs.realpath(root)===root && info.isDirectory() && !info.isSymbolicLink() && info.uid===process.getuid?.() && (info.mode&0o022)===0,"APP_DATABASE_RELAY_ROOT_INVALID");
  const checkAuthority=async()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(input.authorize).then(v=>v===true?"allowed" as const:"denied" as const,()=>"unavailable" as const),
        new Promise<"unavailable">(resolve=>{timer=setTimeout(()=>resolve("unavailable"),publicationRuntime?PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS:2000);}),
      ]);
    } finally { if(timer)clearTimeout(timer); }
  };
  requireThat(await checkAuthority()==="allowed");
  const upstreamSocket = target.transport === "private-unix" || hostedUnix ? await pinPrivateUpstream(root) : undefined;
  const directory=await fs.mkdtemp(path.join(root,"db-"));
  const socketPath=path.join(directory,SOCKET_FILE);
  const sessions=new Set<Set<Socket>>();
  let closed=false, closePromise:Promise<void>|undefined, timer:ReturnType<typeof setTimeout>|undefined, poll:ReturnType<typeof setInterval>|undefined;
  let pendingCheck:Promise<boolean>|undefined;
  let authorityEpoch=0;
  let revisionPaused=false;
  let suspendedAt:number|null=null;
  let expiresAt=Infinity;
  function live(){
    if(!closed&&performance.now()>=expiresAt)void close("lease_expired").catch(()=>{});
    if(!closed&&suspendedAt!==null&&performance.now()-suspendedAt>=RENEWAL_OUTAGE_MS)
      void close("authority_unavailable").catch(()=>{});
    return !closed;
  }
  const armExpiry=()=>{if(timer)clearTimeout(timer);expiresAt=publicationRuntime?publicationExpiresAt:performance.now()+input.leaseMs;timer=setTimeout(()=>{void close("lease_expired").catch(()=>{});},Math.max(0,expiresAt-performance.now()));};
  function suspend(){
    if(suspendedAt===null)suspendedAt=performance.now();
    for(const set of sessions)for(const socket of set)socket.destroy();
  }
  function authorized(){
    if(!live()||revisionPaused)return Promise.resolve(false);
    if(pendingCheck)return pendingCheck;
    const epoch=authorityEpoch;
    const check:Promise<boolean>=checkAuthority().then(result=>{
      if(!live()||revisionPaused||epoch!==authorityEpoch)return false;
      if(result==="allowed"){
        if(suspendedAt!==null)console.info("GEN9_DATABASE_RELAY_RESTORED");
        suspendedAt=null;
        if(renewable)armExpiry();
        return true;
      }
      if(result==="denied"||!renewable){
        void close(result==="denied"?"authority_denied":"authority_unavailable").catch(()=>{});
        return false;
      }
      if(suspendedAt===null){
        console.info("GEN9_DATABASE_RELAY_SUSPENDED",{reason:"authority_unavailable"});
        suspend();
      }
      return false;
    }).finally(()=>{if(pendingCheck===check)pendingCheck=undefined;});
    pendingCheck=check;
    return check;
  }
  function suspendForRevision(){
    if(!renewable||!live()||revisionPaused)return false;
    revisionPaused=true;
    authorityEpoch++;
    pendingCheck=undefined;
    suspend();
    return true;
  }
  async function resumeAfterRevision(){
    if(!renewable||!live()||!revisionPaused)return false;
    revisionPaused=false;
    authorityEpoch++;
    pendingCheck=undefined;
    return authorized();
  }
  type HandshakeStage="startup_packet"|"authority"|"upstream_identity"|"upstream_connect"|"ssl_negotiation"|"tls_verification"|"deadline";
  const lastFailure=new Map<HandshakeStage,number>();
  function reportFailure(stage:HandshakeStage){
    const now=performance.now(),previous=lastFailure.get(stage);
    if(previous!==undefined&&now-previous<10_000)return;
    lastFailure.set(stage,now);
    console.info("GEN9_DATABASE_RELAY_HANDSHAKE_FAILED",{stage});
  }
  const server=createServer({pauseOnConnect:true},client=>{
    client.on("error",()=>{});
    if(!live() || sessions.size>=CONNECTION_LIMIT){client.destroy();return;}
    const sockets=new Set<Socket>([client]);sessions.add(sockets);
    let finished=false;
    const finish=()=>{if(finished)return;finished=true;clearTimeout(deadline);sessions.delete(sockets);for(const s of sockets)s.destroy();};
    let stage:HandshakeStage="startup_packet";
    const deadline=setTimeout(()=>{reportFailure("deadline");finish();},publicationRuntime?PUBLICATION_RUNTIME_AUTHORITY_HANDSHAKE_MS:HANDSHAKE_MS);
    const track=(s:Socket)=>{sockets.add(s);s.on("error",finish);s.once("close",finish);};
    client.once("close",finish);client.on("error",finish);
    void (async()=>{
      const prefix=await readExact(client,4);const length=prefix.readUInt32BE(0);
      requireThat(length>=9 && length<=STARTUP_LIMIT);
      const startup=Buffer.concat([prefix,await readExact(client,length-4)]);
      assertPostgresRelayStartup(startup,target);
      stage="authority";
      requireThat(await authorized()&&live()&&!finished);
      stage="upstream_identity";
      if (upstreamSocket) await upstreamSocket.verify();
      requireThat(live() && suspendedAt===null && !finished);
      stage="upstream_connect";
      const upstream = upstreamSocket ? createConnection(upstreamSocket.socket) : createConnection({host:target.host,port:target.port});
      track(upstream);
      await waitFor(upstream,"connect");
      stage="upstream_identity";
      if (upstreamSocket) await upstreamSocket.verify();
      requireThat(live() && suspendedAt===null && !finished);
      stage="ssl_negotiation";
      const request=Buffer.alloc(8);request.writeUInt32BE(8);request.writeUInt32BE(80877103,4);
      upstream.write(request);
      requireThat((await readExact(upstream,1))[0]===83,"APP_DATABASE_RELAY_TLS_REQUIRED");
      stage="tls_verification";
      const secure:TLSSocket=tlsConnect({socket:upstream,ca:target.caPem,rejectUnauthorized:true,minVersion:"TLSv1.2",checkServerIdentity:(_host,cert)=>checkServerIdentity(target.host,cert)});
      track(secure);await waitFor(secure,"secureConnect");
      requireThat(secure.authorized && live() && suspendedAt===null && !finished);
      // Do not forward any startup bytes before verified upstream TLS.
      secure.write(startup);
      clearTimeout(deadline);
      client.pipe(secure);secure.pipe(client);
    })().catch(error=>{
      reportFailure(stage);
      finish();
      if(error instanceof PostgresRelayFault&&error.code==="APP_DATABASE_UPSTREAM_SOCKET_CHANGED")
        void close("upstream_replaced").catch(()=>{});
    });
  });
  const close=(reason:"explicit_close"|"lease_expired"|"authority_denied"|"authority_unavailable"|"upstream_replaced"|"listener_error"|"startup_failure"="explicit_close")=>{
    if(closePromise)return closePromise;
    closed=true;
    if(renewable)console.info("GEN9_DATABASE_RELAY_RETIRED",{reason});if(timer)clearTimeout(timer);if(poll)clearInterval(poll);
    for(const set of sessions)for(const s of set)s.destroy();
    closePromise=(async()=>{
      if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
      await fs.rm(directory,{recursive:true,force:true});
    })();return closePromise;
  };
  try {
    requireThat(Buffer.byteLength(socketPath)<100,"APP_DATABASE_RELAY_PATH_TOO_LONG");
    await fs.chmod(directory,0o750);
    await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(socketPath,()=>{server.off("error",reject);resolve();});});
    server.on("error",()=>{void close("listener_error").catch(()=>{});});
    await fs.chmod(socketPath,0o660);
    requireThat(!closed);
    armExpiry();
    requireThat(live());
    poll=setInterval(()=>{void authorized().catch(()=>close("authority_unavailable")).catch(()=>{});},1000);
    return Object.freeze({directory,isOpen:live,isAvailable:()=>live()&&!revisionPaused&&suspendedAt===null,suspendForRevision,resumeAfterRevision,close:()=>close()});
  } catch { await close("startup_failure");throw new PostgresRelayFault("APP_DATABASE_RELAY_UNAVAILABLE"); }
}
