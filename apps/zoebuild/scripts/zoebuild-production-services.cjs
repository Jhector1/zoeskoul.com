'use strict';
const fs=require('node:fs');
const {isIP}=require('node:net');
const {X509Certificate,createPrivateKey}=require('node:crypto');
const {checkServerIdentity}=require('node:tls');
const https=require('node:https');
const TLS_ROOT='/run/zoebuild-authority-tls';
const RECOVERY='/var/lib/zoebuild/recovery', SCRATCH='/var/lib/zoebuild/scratch';
const HEARTBEAT='/tmp/zoebuild-generation-heartbeat';
function need(v){if(!v)throw Error('PRODUCTION_SERVICE_CONFIGURATION_INVALID');}
function authorityAddress(value){
 const m=typeof value==='string'&&/^([0-9.]+):33004$/.exec(value);
 need(m&&isIP(m[1])===4);
 const [a,b]=m[1].split('.').map(Number);
 need(a===10||a===172&&b>=16&&b<=31||a===192&&b===168);
 return m[1];
}
function readAuthorityTls(host,root=TLS_ROOT){
 const ip=authorityAddress(host);
 const cert=fs.readFileSync(root+'/cert.pem'),key=fs.readFileSync(root+'/key.pem'),ca=fs.readFileSync(root+'/ca.pem');
 const leaf=new X509Certificate(cert);
 need(leaf.checkIP(ip)===ip&&leaf.checkPrivateKey(createPrivateKey(key))&&Date.parse(leaf.validFrom)<=Date.now()&&Date.parse(leaf.validTo)>Date.now());
 return {cert,key,ca,minVersion:'TLSv1.2'};
}
function privateDirectory(dir){
 const s=fs.lstatSync(dir);need(s.isDirectory()&&!s.isSymbolicLink()&&(s.mode&0o777)===0o700&&s.uid===process.getuid()&&fs.realpathSync(dir)===dir);
 fs.accessSync(dir,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);
}
function assertServiceStorage(env){
 need(env.ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR===RECOVERY&&env.TMPDIR===SCRATCH);
 privateDirectory(RECOVERY);privateDirectory(SCRATCH);
}
function startHeartbeat(){
 const touch=()=>fs.writeFileSync(HEARTBEAT,String(process.pid),{mode:0o600});
 touch();const timer=setInterval(touch,5000);timer.unref();
 return ()=>{clearInterval(timer);fs.rmSync(HEARTBEAT,{force:true});};
}
function checkHeartbeat(){
 const s=fs.statSync(HEARTBEAT);need(s.isFile()&&Date.now()-s.mtimeMs<25000);
}
async function checkAuthority(host){
 const ip=authorityAddress(host),ca=fs.readFileSync(TLS_ROOT+'/ca.pem');
 await new Promise((ok,no)=>{
  const req=https.request({hostname:'127.0.0.1',port:33004,method:'POST',path:'/api/internal/build/preview-source-authority',headers:{host,'content-length':'2'},ca,checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert)},res=>{res.resume();res.on('end',()=>res.statusCode===403&&res.headers['x-zoe-runner-authority']==='standalone-v1'?ok():no(Error('AUTHORITY_HEALTH_INVALID')));});
  req.setTimeout(5000,()=>req.destroy(Error('AUTHORITY_HEALTH_TIMEOUT')));req.on('error',no);req.end('{}');
 });
}
// Authority shutdown is distinct from the generation supervisor. Keep the
// process alive until both accepted HTTP handlers and Prisma disconnection
// settle; report which phase is stalled without logging request data.
async function stopAuthorityService(gateway,disconnect,report=console.log){
 let stage='http-drain',timer;const started=Date.now();
 const progress=()=>report('ZOEBUILD_PRIVATE_AUTHORITY=DRAINING '+JSON.stringify({stage,elapsedMs:Date.now()-started,...gateway.authorityDrainStatus()}));
 try{
  const drain=gateway.drainAuthority();progress();timer=setInterval(progress,10_000);
  await drain;stage='database-disconnect';progress();await disconnect();
  report('ZOEBUILD_PRIVATE_AUTHORITY=STOPPED');
 }catch(error){report('ZOEBUILD_PRIVATE_AUTHORITY=STOP_FAILED STAGE='+stage);throw error;}
 finally{clearInterval(timer);}
}
module.exports={authorityAddress,readAuthorityTls,assertServiceStorage,startHeartbeat,checkHeartbeat,checkAuthority,stopAuthorityService};
if(require.main===module){Promise.resolve().then(()=>{if(process.argv[2]==='worker-health')return checkHeartbeat();if(process.argv[2]==='authority-health')return checkAuthority(process.env.ZOEBUILD_INTERNAL_AUTHORITY_HOST);throw Error('INVALID_HEALTH_MODE');}).catch(()=>{process.exitCode=1;});}
