import {lstatSync,openSync,fstatSync,readFileSync,closeSync,constants} from 'node:fs';
import {join} from 'node:path';

// Read only the operator-owned marker. Missing marker means open ONLY in a
// verified directory. A missing/malformed directory or marker fails closed.
// In-flight accounting covers upstream HTTP, not durable background work.
export function createIngressAdmissionGate(directory,{ownerUid=0}={}){
 let active=0,uncertain=false;
 // Aggregate, process-scoped evidence only: never retain URL, identity, body,
 // credentials or arbitrary error strings. Historical uncertainty is sticky.
 const scopes=['billing','auth','build','preview','static','other'];
 const reasons=['request-incomplete','upstream-aborted','upstream-response-error',
  'upstream-response-close','upstream-timeout','upstream-request-error',
  'upstream-no-response','client-upload-aborted','proxy-setup-error','unknown'];
 const ambiguous=Object.fromEntries(scopes.map(scope=>[scope,
  Object.fromEntries(reasons.map(reason=>[reason,0]))]));
 let completed=0,notDispatched=0;
 const increment=value=>Math.min(Number.MAX_SAFE_INTEGER,value+1);
 function state(){
  try{
   const d=lstatSync(directory);
   if(!d.isDirectory()||d.uid!==ownerUid||(d.mode&0o777)!==0o755)return 'unavailable';
   let fd;
   try{fd=openSync(join(directory,'closed'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
   catch(e){return e.code==='ENOENT'?'open':'unavailable';}
   try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==ownerUid||(s.mode&0o777)!==0o644||s.nlink!==1||s.size!==7)return 'unavailable';
    return readFileSync(fd,'utf8')==='closed\n'?'closed':'unavailable';
   }finally{closeSync(fd);}
  }catch{return 'unavailable';}
 }
 return Object.freeze({
  snapshot(){const status=state();return {status,inFlight:active,uncertain,drained:status==='closed'&&active===0&&!uncertain};},
  diagnostics(){
   return {schema:1,completed,notDispatched,
    ambiguous:Object.fromEntries(scopes.map(scope=>[scope,{...ambiguous[scope]}]))};
  },
  begin(scope='other'){
   if(state()!=='open')return null;
   if(!scopes.includes(scope))scope='other';
   active++;let ended=false;
   return (confirmed,reason)=>{
    if(ended)return;ended=true;active--;
    if(confirmed===true){
     if(reason==='not-dispatched')notDispatched=increment(notDispatched);
     else completed=increment(completed);
    }else{
     uncertain=true;
     const key=reasons.includes(reason)?reason:'unknown';
     ambiguous[scope][key]=increment(ambiguous[scope][key]);
    }
   };
  }
 });
}
