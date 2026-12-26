import {createServer} from "node:http";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
const run=promisify(execFile);
const cwd=fileURLToPath(new URL("../",import.meta.url));
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const code=readFileSync(new URL("../../../zoe-infra/hosts/zoebuild/production/deployment/runner_admission.py",import.meta.url),"utf8").split('STORAGE_PROBE="""')[1].split('"""')[0];
const secret="local-fixture-".repeat(4);
// Old generic response, rejected schema, then migrated service. The child
// inherits no application credentials or production authority endpoint.
let mode=0,requests=0;
const server=createServer(async(req,res)=>{
 requests++;
 let raw="";for await (const chunk of req)raw+=chunk;
 assert.equal(req.headers["x-zoebuild-preview-authority"],secret);
 assert.deepEqual(JSON.parse(raw),{previewStorage:{probe:"v1"}});
 res.writeHead(mode===1?409:200,{"Content-Type":"application/json"});
 res.end(JSON.stringify([{ok:true},{ok:false},{ok:true,previewStorage:"v1"}][mode]));
});
await new Promise((resolve,reject)=>server.on("error",reject).listen(0,"127.0.0.1",resolve));
try{
 for(mode=0;mode<3;mode++){
  const child=run(process.execPath,["--import=tsx","-e",code],{cwd,timeout:15000,env:{PATH:process.env.PATH,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:secret,ZOEBUILD_PREVIEW_AUTHORITY_URL:"http://127.0.0.1:"+server.address().port+"/api/internal/build/preview-source-authority"}});
  if(mode===2)assert.equal((await child).stdout.trim(),"PREVIEW_STORAGE_V1");
  else await assert.rejects(child,error=>error.code===1&&error.stdout==="");
 }
 assert.equal(requests,3);
 console.log("Compiled candidate probe passed all three loopback cases");
}finally{server.close();}
