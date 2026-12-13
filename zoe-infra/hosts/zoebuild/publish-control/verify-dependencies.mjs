import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { isAbsolute } from "node:path";
import { ATTESTATION_WORKER } from "./runtimeDependencyTreeWorker.ts";
// Operator verification only. No dependency code is imported or executed.
export async function verifyRuntimeDependencyTree(root,expected) {
  if (!isAbsolute(root) || !/^[a-f0-9]{64}$/.test(expected.treeSha256??"") ||
      !Number.isSafeInteger(expected.treeBytes) || expected.treeBytes<=0 ||
      !Number.isSafeInteger(expected.treeEntries) || expected.treeEntries<=0) return false;
  return new Promise(resolve=>{
    let worker;try {worker=new Worker(ATTESTATION_WORKER,{eval:true,execArgv:[],env:{},workerData:{root,options:{portableOrder:true},maxFiles:expected.treeEntries,maxBytes:expected.treeBytes},resourceLimits:{maxOldGenerationSizeMb:48,maxYoungGenerationSizeMb:8,stackSizeMb:4}});}catch{return resolve(false);}
    let result;let failed=false;
    const timer=setTimeout(()=>{failed=true;void worker.terminate();},600000);
    worker.once("message",v=>{result=v;});worker.once("error",()=>{failed=true;});
    worker.once("exit",code=>{clearTimeout(timer);resolve(!failed&&code===0&&result?.ok===true&&result.tree.digest===expected.treeSha256&&result.tree.bytes===expected.treeBytes&&result.tree.files===expected.treeEntries);});
  });
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [root,digest,bytes,entries,...extra]=process.argv.slice(2);
  if(extra.length||root!=="/workspace/node_modules"||!/^[1-9]\d*$/.test(bytes??"")||!/^[1-9]\d*$/.test(entries??"")) process.exit(2);
  if(!await verifyRuntimeDependencyTree(root,{treeSha256:digest,treeBytes:Number(bytes),treeEntries:Number(entries)}))process.exit(1);
  console.log("GEN8E_RUNTIME_DEPENDENCY_TREE_VERIFIED=PASS");
}
