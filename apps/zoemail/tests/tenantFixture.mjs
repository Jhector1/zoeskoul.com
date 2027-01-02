// Disposable PostgreSQL 18 harness. Each process has one restricted login.
// The browser process owns synthetic Accounts leases. IPC replaces private DNS.
import {registerHooks} from "node:module";
import {fork,execFileSync} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {once} from "node:events";

const dir=process.env.PGHOST;
if(!/^\/tmp\/zoemail-first\.[a-zA-Z0-9]{8}$/.test(dir)||process.env.PGPORT!=="55437"||
   process.env.PGDATABASE!=="zoe_fresh_mail_test"||process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL!=="redis://127.0.0.1:55441/0")
  throw Error("Disposable fixture required");
// Same server-only marker alias as in the Vitest server tests.
registerHooks({resolve(s,c,next){return s==="server-only"?{shortCircuit:true,url:"data:text/javascript,export {}"}:next(s,c)}});
const {newBrowserLogin,endBrowserLogin}=await import("@zoeskoul/platform-server/auth/browserAuthority");

if(process.send){
  const {workspaceCommand,workspaceError}=await import("../src/workspaceCommand.ts");
  const {verify}=await import("../src/session.ts");
  process.on("message",async({secret,body})=>{
    const {identity,input,projectId}=JSON.parse(body);
    let response;
    try{
      if(secret!==process.env.ZOEMAIL_WORKSPACE_SECRET||!await verify(identity.userId,identity.authority))
        throw Error("MAIL_SESSION_EXPIRED");
      response=await workspaceCommand({identity,tenantId:process.env.ZOEMAIL_BUSINESS},input,projectId??undefined);
    }catch(error){response=workspaceError(error);}
    process.send({status:response.status,body:await response.text()});
  });
  process.send("ready");
}else{
  const {directoryPeer,forwardWorkspace}=await import("@zoeskoul/platform-server/mail/directory");
  const actors=new Map(),peers=new Map();
  const key=()=>randomBytes(32).toString("hex");
  const url=(login,password)=>"postgresql://"+login+":"+password+"@127.0.0.1:55437/zoe_fresh_mail_test";
  const password=key();
  const epochs=execFileSync("psql",["-XAtqw","-v","ON_ERROR_STOP=1"],{encoding:"utf8",input:`
    ALTER ROLE zoemail_directory PASSWORD '${password}';
    UPDATE "CodeProject" SET "ownerId"='alpha' WHERE id='alpha';
    UPDATE "MailBox" SET health='queued' WHERE "tenantId" IN ('mail-alpha','mail-beta');
    INSERT INTO "PlatformBusinessResource" ("businessId",kind,"resourceId") SELECT "tenantId",'mailbox',id FROM "MailBox" ON CONFLICT DO NOTHING;
    INSERT INTO "PlatformBusinessPermission" ("businessId","userId",kind,"resourceId",permission)
    SELECT "tenantId","userId",'mailbox',id,'mail.read' FROM "MailBox" ON CONFLICT DO NOTHING;
    SELECT "userId",epoch FROM "ZoeBuildGenerationAccountAuthority" WHERE "userId" IN ('alpha','beta') ORDER BY 1;
  `});
  Object.assign(process.env,{NODE_ENV:"production",DATABASE_URL:url("zoemail_directory",password),
    ZOEMAIL_DIRECTORY_ENABLED:"1",ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_DIRECTORY_WORKSPACE_KEY:key(),
    ZOEMAIL_PRODUCTION_ENABLED:"1",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",
    ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",
    ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"https://zoeskoul.com",ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com",
    ZOESKOUL_MAIL_ORIGIN:"https://mail.zoeskoul.com",ZOESKOUL_TRUSTED_BROWSER_ORIGINS:"https://mail.zoeskoul.com"});
  try{
    for(const row of epochs.trim().split("\n")){
      const [userId,epoch]=row.split("|");
      const business="mail-"+userId;
      const route=createHash("sha256").update(business).digest("hex").slice(0,32);
      const {origin,secret}=directoryPeer("WORKSPACE",route);
      const env={NODE_ENV:"development",ZOEMAIL_LOCAL:"1",ZOEMAIL_BUSINESS:business,ZOEMAIL_WORKSPACE_SECRET:secret,
        DATABASE_URL:url("zoe_mail_tenant_"+route,readFileSync(dir+"/"+route+"/database","utf8"))};
      for(const k of ["PATH","PGPORT","PGHOST","PGDATABASE","ZOESKOUL_BUILD_HANDOFF_REDIS_URL"])env[k]=process.env[k];
      const child=fork(fileURLToPath(import.meta.url),[],{env});
      peers.set(origin+"/api/internal/workspace",child);
      if((await Promise.race([once(child,"message"),once(child,"exit")]))[0]!=="ready")throw Error("fixture startup");
      actors.set(userId,{userId,authority:await newBrowserLogin(userId,epoch,Date.now()+300000)});
    }
    globalThis.fetch=async(address,init)=>{
      const child=peers.get(address);
      if(!child)throw Error("Unknown peer");
      const pending=once(child,"message",{signal:init.signal});
      child.send({secret:init.headers["x-zoemail-workspace"],body:init.body});
      const [{status,body}]=await pending;
      return new Response(body,{status,headers:{"content-type":"application/json"}});
    };
    const {run}=await import("./twoTenantBrowser.mjs");
    await run(async(user,project,input,extra={})=>{
      const actor=actors.get(user);
      if(extra.logout)return {status:200,json:await endBrowserLogin(user,actor.authority)};
      const response=await forwardWorkspace(actor,project,input,extra.business);
      return {status:response.status,json:await response.json()};
    });
  }finally{
    for(const child of peers.values())child.kill();
    globalThis.__zoeskoulBuildHandoffRedis?.disconnect();
    await globalThis.prisma?.$disconnect();
  }
}
