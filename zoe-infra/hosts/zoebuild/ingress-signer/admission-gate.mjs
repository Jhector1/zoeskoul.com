import {lstatSync,openSync,fstatSync,readFileSync,closeSync,constants} from 'node:fs';
import {join} from 'node:path';

// Read only the operator-owned marker. Missing marker means open ONLY in a
// verified directory. A missing/malformed directory or marker fails closed.
// In-flight accounting covers upstream HTTP, not durable background work.
export function createIngressAdmissionGate(directory,{ownerUid=0}={}){
 let active=0,uncertain=false;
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
  begin(){
   if(state()!=='open')return null;
   active++;let ended=false;
   return (completed)=>{if(ended)return;ended=true;active--;if(completed!==true)uncertain=true;};
  }
 });
}
