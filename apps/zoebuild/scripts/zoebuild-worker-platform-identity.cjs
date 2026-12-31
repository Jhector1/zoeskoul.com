'use strict';
const {platform: platformPostgres}=require('../../../packages/app-config/postgres-policy.json');
// Deployment identity follows the existing Web host DB17 guard. Production
// values come from the service environment, never development dotenv files.
function fail(code){throw Object.assign(new Error(code),{code});}
function need(value,code){if(!value)fail(code);}
const HOSTED_RENEWAL_ROLE="zoebuild_hosted_renewal";
function resolveWorkerPlatformIdentity(env,{renewalOnly=false}={}){
 const environment=env.NODE_ENV;
 need(environment==='development'||environment==='production','WORKER_ENVIRONMENT_INVALID');
 let url;try{url=new URL(env.DATABASE_URL);}catch{fail('WORKER_DATABASE_URL_INVALID');}
 if(environment==='development'){
  need(!renewalOnly,'WORKER_RENEWAL_PRODUCTION_REQUIRED');
  need(['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&url.pathname==='/learnoir_db','WORKER_LOCAL_DATABASE_IDENTITY_INVALID');
  return {environment,database:'learnoir_db'};
 }
 need(url.protocol==='postgresql:'&&url.hostname===platformPostgres.activeHost&&url.port==='5432'&&url.pathname==='/zoeskoul'&&url.username===(renewalOnly?HOSTED_RENEWAL_ROLE:'zoeskoul_app')&&url.password&&!url.hash,'WORKER_PRODUCTION_DATABASE_IDENTITY_INVALID');
 // pg connection-string query parameters can override host/user/database.
 // Only schema and explicit transport parameters are accepted here.
 const keys=new Set();
 for(const [key,value] of url.searchParams){
  need(!keys.has(key),'WORKER_DATABASE_QUERY_INVALID');keys.add(key);
  need((key==='schema'&&value==='public')||(key==='sslmode'&&['disable','require','verify-ca','verify-full'].includes(value)),'WORKER_DATABASE_QUERY_INVALID');
 }
 for(const key of ['ADMIN_DATABASE_URL','WEB_DATABASE_URL','DIRECT_URL','MIGRATION_DATABASE_URL','PGOPTIONS','PGSERVICE','PGSERVICEFILE'])
  need(env[key]===undefined,'WORKER_DATABASE_OVERRIDE_FORBIDDEN');
 const systemId=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID;
 need(typeof systemId==='string'&&/^[1-9][0-9]{0,19}$/.test(systemId),'WORKER_PRODUCTION_CLUSTER_ID_REQUIRED');
 // Production rate limiting is fail-closed. This is configuration validation,
 // not a claim that Redis is reachable.
 if(!renewalOnly){
 let redis;try{redis=new URL(env.UPSTASH_REDIS_REST_URL);}catch{fail('WORKER_PRODUCTION_RATE_LIMIT_REQUIRED');}
 need(redis.protocol==='https:'&&!!redis.hostname&&!redis.username&&!redis.password&&typeof env.UPSTASH_REDIS_REST_TOKEN==='string'&&env.UPSTASH_REDIS_REST_TOKEN.trim().length>0,'WORKER_PRODUCTION_RATE_LIMIT_REQUIRED');
 }
 return {environment,database:'zoeskoul',role:renewalOnly?HOSTED_RENEWAL_ROLE:'zoeskoul_app',port:5432,systemId};
}
// Shared identity for the saved-source and application-database authorities.
// A service environment chooses the expected database; callers still prove
// the actual database, cluster, role and primary state inside their own SQL.
function resolveAuthorityPlatformIdentity(env){
 try{
  if(env.NODE_ENV==='production'){
   const identity=resolveWorkerPlatformIdentity(env);
   return {database:identity.database,port:identity.port,role:identity.role};
  }
  if(env.NODE_ENV!=='development'&&env.NODE_ENV!=='test')return null;
  const url=new URL(env.DATABASE_URL);
  if(!['postgres:','postgresql:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.pathname!=='/learnoir_db'||url.port!=='55432'||url.hash)return null;
  const seen=new Set();
  for(const [key,value] of url.searchParams){
   if(seen.has(key)||!((key==='schema'&&value==='public')||(key==='sslmode'&&['disable','allow','prefer','require','verify-ca','verify-full'].includes(value))))return null;
   seen.add(key);
  }
  return {database:'learnoir_db',port:55432,role:null};
 }catch{return null;}
}
function verifyWorkerPlatformObservation(identity,rows,productionRows){
 need(Array.isArray(rows)&&rows.length===1&&rows[0].db===identity.database&&rows[0].ro==='on'&&rows[0].journal===true&&rows[0].checkpoint===true,'WORKER_DATABASE_OBSERVATION_INVALID');
 if(identity.environment==='production'){
  const p=productionRows?.[0];
  need(productionRows?.length===1&&p&&p.role===identity.role&&p.schema==='public'&&p.port===identity.port&&Number.isSafeInteger(p.version)&&Math.floor(p.version/10000)===platformPostgres.activeMajor&&p.primary===true&&p.system_id===identity.systemId,'WORKER_PRODUCTION_CLUSTER_IDENTITY_MISMATCH');
  need(rows[0].authority===true&&rows[0].commerce_authority===true,'WORKER_PRODUCTION_MIGRATIONS_REQUIRED');
 }
 return rows[0];
}
// Only the grant projection may use the dedicated read-only role. The saved
// source, migration and generation authorities retain their writer identity.
function resolveHostedGrantPlatformIdentity(env){
 if(env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS!=="1")return resolveAuthorityPlatformIdentity(env);
 try{
  const identity=resolveWorkerPlatformIdentity(env,{renewalOnly:true});
  return {database:identity.database,port:identity.port,role:identity.role};
 }catch{return null;}
}
module.exports={resolveWorkerPlatformIdentity,verifyWorkerPlatformObservation,resolveAuthorityPlatformIdentity,resolveHostedGrantPlatformIdentity,HOSTED_RENEWAL_ROLE};
