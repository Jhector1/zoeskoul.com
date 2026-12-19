import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,chmodSync,writeFileSync,utimesSync,unlinkSync,symlinkSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readMaintenanceProgress,renderMaintenanceDocument} from "./maintenance-page.mjs";

test("reads only valid current root-owned projection and renders real milestones",()=>{
 const dir=mkdtempSync(join(tmpdir(),"zb-progress-")),admissionDirectory=join(dir,"admission"),directory=join(dir,"status");
 mkdirSync(admissionDirectory,{mode:0o755});mkdirSync(directory,{mode:0o755});chmodSync(admissionDirectory,0o755);chmodSync(directory,0o755);
 const marker=join(admissionDirectory,"closed"),path=join(directory,"status.json"),t=Date.now()-2000;
 writeFileSync(marker,"closed\n",{mode:0o644});chmodSync(marker,0o644);utimesSync(marker,t/1000,t/1000);
 const read=()=>readMaintenanceProgress({directory,admissionDirectory,ownerUid:process.getuid()});
 const base={schema:1,updateId:"a".repeat(16),phase:"updating",updatedAt:new Date(t+1000).toISOString(),progress:45};
 function save(v){writeFileSync(path,JSON.stringify(v),{mode:0o644});chmodSync(path,0o644);}
 try{
  assert.equal(read(),null);
  for(const [phase,progress] of [["preparing",0],["draining",15],["updating",45],["verifying",80],["verifying",95]]){
   save({...base,phase,progress});assert.deepEqual(read(),{phase,progress});
   const html=renderMaintenanceDocument(read());assert.match(html,new RegExp('max="100" value="'+progress+'"'));assert.doesNotMatch(html,/<script|https?:\/\//);
   assert.doesNotMatch(html,/aaaaaaaaaaaaaaaa/);
  }
  for(const v of [{...base,progress:100},{...base,progress:-1},{...base,progress:2.5},{...base,progress:"45"},{...base,extra:"secret"},{...base,phase:"<script>"},{...base,updatedAt:new Date(t-1000).toISOString()},{...base,updatedAt:new Date(Date.now()+60000).toISOString()},{...base,phase:"completed",progress:100}]){
   save(v);assert.equal(read(),null);assert.doesNotMatch(renderMaintenanceDocument(read()),/<progress /);
  }
  const {progress,...rest}=base;save({...rest,phase:"attention"});assert.deepEqual(read(),{phase:"attention"});assert.match(renderMaintenanceDocument(read()),/needs attention/);assert.doesNotMatch(renderMaintenanceDocument(read()),/<progress /);
  save(base);chmodSync(path,0o666);assert.equal(read(),null);
  chmodSync(path,0o644);unlinkSync(path);symlinkSync(marker,path);assert.equal(read(),null);
  unlinkSync(path);save(base);unlinkSync(marker);assert.equal(read(),null);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test("no fabricated progress when no verified status is available",()=>{
 const html=renderMaintenanceDocument(null);
 assert.match(html,/Verified progress is not yet available/);assert.doesNotMatch(html,/<progress /);
 assert.doesNotMatch(renderMaintenanceDocument({phase:"completed",progress:100}),/<progress /);
});
