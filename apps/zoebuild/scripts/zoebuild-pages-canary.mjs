// Operator-only exact fixture. Reuses the application's provisioning core.
// Node >=24. No customer source, DNS/tunnel changes, or production activation.
import {registerHooks} from "node:module";
import {createHash,randomUUID} from "node:crypto";
import {constants,openSync,closeSync,fstatSync,readFileSync,writeFileSync,fsyncSync,mkdirSync,lstatSync,renameSync,unlinkSync,existsSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
registerHooks({resolve(specifier,ctx,next){if(specifier.startsWith(".")&&!/\.(?:mjs|js|ts|json)$/i.test(specifier))return next(specifier+".ts",ctx);return next(specifier,ctx);}});
const {advancePagesProvision,reservePagesConfig,validatePagesConfig,pagesProxyPackage,derivePagesCredential,createPagesProvisionApi,provePagesTransport}=await import("../src/lib/build/reactPreviewPagesProvisionCore.ts");
const FIXTURE="zoebuild-edge-canary",bundle=pagesProxyPackage(FIXTURE,"canary");
const fail=code=>{throw Error(code);};
const need=(v,code)=>{if(!v)fail(code);};
const emit=(key,value)=>console.log(key+"="+JSON.stringify(value));
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stable=rows=>rows.map(p=>({id:p.id,name:p.name,subdomain:p.subdomain})).sort((a,b)=>a.id.localeCompare(b.id));
const privateJson=(path,kind)=>{
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&(s.mode&0o777)===0o600&&s.size>0&&s.size<=8192,"PRIVATE_FILE_UNSAFE");
  const raw=readFileSync(fd,"utf8"),v=JSON.parse(raw);need(JSON.stringify(v)===raw,"PRIVATE_JSON_NOT_CANONICAL");
  if(kind==="token")need(Object.keys(v).join(",")==="apiToken"&&/^[A-Za-z0-9_-]{20,512}$/.test(v.apiToken),"PAGES_TOKEN_INVALID");
  if(kind==="master")need(Object.keys(v).join(",")==="secret"&&/^[a-f0-9]{64}$/.test(v.secret),"PREVIEW_MASTER_INVALID");
  return v;
 }finally{closeSync(fd);}
};
function args(argv){
 const [action,...rest]=argv,opts={};
 need(["plan","prepare","resume","verify"].includes(action),"CANARY_ACTION_INVALID");
 for(let i=0;i<rest.length;i++){
  const k=rest[i];need(["--account-id","--plan-sha","--confirm"].includes(k)&&!(k in opts),"CANARY_OPTION_INVALID");
  if(k==="--confirm")opts[k]=true;else{need(i+1<rest.length,"CANARY_ARGUMENT_MISSING");opts[k]=rest[++i];}
 }
 need(/^[a-f0-9]{32}$/.test(opts["--account-id"]??""),"ACCOUNT_ID_REQUIRED");
 need((action==="prepare"||action==="resume")===Boolean(opts["--confirm"]),"CANARY_CONFIRM_REQUIRED");
 need(action==="prepare"?/^[a-f0-9]{64}$/.test(opts["--plan-sha"]??""):!opts["--plan-sha"],"CANARY_PLAN_SHA_REQUIRED");
 return {action,account:opts["--account-id"],planSha:opts["--plan-sha"]};
}
const root=join(homedir(),".zoeskoul"),secrets=join(root,"secrets"),dir=join(root,"pages-preview-canary"),state=join(dir,"journal.json"),lock=join(dir,"operator.lock");
function safeDir(path){
 const s=lstatSync(path);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&(s.mode&0o022)===0,"CANARY_DIRECTORY_UNSAFE");
}
function lockState(){
 safeDir(root);if(!existsSync(dir))mkdirSync(dir,{mode:0o700});safeDir(dir);
 need((lstatSync(dir).mode&0o777)===0o700,"CANARY_DIRECTORY_MODE");
 const fd=openSync(lock,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{writeFileSync(fd,String(process.pid));fsyncSync(fd);}finally{closeSync(fd);}
 return ()=>unlinkSync(lock);
}
function persist(c){
 validatePagesConfig(c,FIXTURE);need(c.mode==="canary"&&c.bundleSha256===bundle.sha256,"CANARY_STATE_DRIFT");
 const temp=join(dir,"journal-"+randomUUID()+".tmp");
 let fd;
 try{
  fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  writeFileSync(fd,JSON.stringify(c));fsyncSync(fd);closeSync(fd);fd=undefined;
  renameSync(temp,state);const d=openSync(dir,constants.O_RDONLY);try{fsyncSync(d);}finally{closeSync(d);}
 }finally{if(fd!==undefined)closeSync(fd);if(existsSync(temp))unlinkSync(temp);}
}
function readState(account){
 const c=validatePagesConfig(privateJson(state,"state"),FIXTURE);
 need(c.accountId===account&&c.mode==="canary"&&c.bundleSha256===bundle.sha256&&!["retire","delete-pending","deleted"].includes(c.phase),"CANARY_STATE_DRIFT");
 return c;
}
// Diagnostics expose only structural evidence. Never log headers, raw response,
// credentials, provider error text, project names other than the fixed fixture.
async function observedFetch(url,init){
 const r=await fetch(url,init);
 const u=new URL(url),method=init?.method??"GET";
 const route=u.pathname.endsWith("/deployments")?"deployments":u.pathname.endsWith("/projects")?"projects":"fixture";
 const e={method,route,status:r.status};
 // The adapter still independently bounds and validates the response. Only
 // inspect the short HTTP status; never clone an unbounded body for logging.
 emit("PAGES_API_STATUS",e);
 return r;
}
async function plan(api){
 const rows=await api.listProjects(),matches=rows.filter(p=>p.name===bundle.hostname.slice(0,-10)||p.subdomain===bundle.hostname);
 need(matches.length===0,"CANARY_HOST_ALREADY_EXISTS");
 need(rows.length<100,"PAGES_ACCOUNT_CAPACITY");
 const data={accountId:api.accountId,hostname:bundle.hostname,bundleSha256:bundle.sha256,projectCount:rows.length,inventorySha256:digest(stable(rows))};
 return {data,sha:digest(data)};
}
async function main(){
 const {action,account,planSha}=args(process.argv.slice(2));
 safeDir(root);safeDir(secrets);
 const api=createPagesProvisionApi(account,privateJson(join(secrets,"zoebuild-cloudflare-pages-token.json"),"token").apiToken,observedFetch,value=>emit("PAGES_API_SHAPE",value));
 if(action==="plan"){
  need(!existsSync(state),"CANARY_JOURNAL_ALREADY_EXISTS");
  const p=await plan(api);emit("PAGES_CANARY_PLAN",p.data);console.log("PAGES_CANARY_PLAN_SHA256="+p.sha);
  console.log("PROVIDER_MUTATED=NO PREVIEW_CUTOVER_AUTHORIZED=NO");return;
 }
 const release=lockState();
 try{
  let c;
  const secret=derivePagesCredential(privateJson(join(secrets,"zoebuild-cloudflare-preview.json"),"master").secret,bundle.hostname);
  if(action==="prepare"){
   need(!existsSync(state),"CANARY_JOURNAL_ALREADY_EXISTS");
   const reviewed=await plan(api);need(reviewed.sha===planSha,"CANARY_PLAN_DRIFT");
   c=reservePagesConfig(FIXTURE,account,randomUUID(),"canary");persist(c);
  }else c=readState(account);
  const port={...api,prove:provePagesTransport,checkpoint:async next=>{persist(next);c=next;emit("PAGES_CANARY_CHECKPOINT",{phase:c.phase,projectRef:c.projectRef,deploymentRef:c.deploymentRef});}};
  if(action==="verify"){
   need(["proof","ready"].includes(c.phase),"CANARY_NOT_DEPLOYED");
   const result=await advancePagesProvision(FIXTURE,c,secret,100,port);
   emit("PAGES_CANARY_VERIFICATION",{hostname:c.hostname,phase:c.phase,result});
   need(result==="ready","CANARY_SIGNED_TRANSPORT_NOT_READY");
   console.log("PAGES_CANARY_TRANSPORT=PASS BROWSER_ISOLATION_VERIFIED=NO HMR_VERIFIED=NO PREVIEW_CUTOVER_AUTHORIZED=NO");return;
  }
  for(let i=0;i<5&&!["proof","ready"].includes(c.phase);i++){
   const before=c.phase,result=await advancePagesProvision(FIXTURE,c,secret,100,port);
   if(result==="capacity")fail("PAGES_ACCOUNT_CAPACITY");
   if(c.phase===before)break;
  }
  emit("PAGES_CANARY_STATE",{hostname:c.hostname,phase:c.phase,projectRef:c.projectRef,deploymentRef:c.deploymentRef});
  if(!["proof","ready"].includes(c.phase))fail("CANARY_RECONCILIATION_PENDING");
  console.log("PAGES_CANARY_DEPLOYMENT_RECEIPT=PASS SIGNED_TRANSPORT_VERIFIED=NO PREVIEW_CUTOVER_AUTHORIZED=NO");
 }finally{release();}
}
main().catch(error=>{
 const code=typeof error?.message==="string"&&/^[A-Z][A-Z0-9_]{1,100}$/.test(error.message)?error.message:"CANARY_OPERATION_UNAVAILABLE";
 console.error("PAGES_CANARY_BLOCKED="+code);process.exitCode=1;
});
