// Test transport only. The installed Upstash clients choose the scripts and keys.
// Redis executes the unmodified Lua. No limiter behavior is simulated here.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { relay } from "../../../zoe-infra/hosts/web/payment-upstash/relay.cjs";
const host="lab-22d.upstash.io";
const lab="/private/tmp/zoe22c/lab/";
const token=process.env.V22D_TOKEN;
if(process.env.PAYMENT_TEST_DATABASE!=="isolated22" || !/^[a-f0-9]{64}$/.test(token))throw Error("LAB_ONLY");
const tls={key:readFileSync(lab+"server.key"),cert:readFileSync(lab+"server.crt")};
const redis=(...args)=>execFileSync("redis-cli",["-h","127.0.0.1","-p","16522","-n","14",...args],{encoding:"utf8"});
if(!redis("info","server").split(/\r?\n/).includes("process_id:"+readFileSync(lab+"redis.pid","utf8").trim()))throw Error("LAB_ONLY");
const mode=process.env.V22D_CASE;
function run(cmd) {
  const [name,...args]=cmd;
  if(!["evalsha","eval","hincrby","expire","hset","hgetall","pexpire","zincrby","zadd","script"].includes(name.toLowerCase()))
    throw Error("Unexpected Redis command");
  const result=redis("--json",name,...args.map(String)).trim();
  if(result.startsWith("error:"))return {error:result.slice(6).replace(/^"|"$/g,"")};
  return {result:JSON.parse(result)};
}
createServer(tls,async(req,res)=>{
  res.setHeader("content-type","application/json");
  if(req.method!=="POST" || req.socket.servername!==host || req.headers.host!==host ||
     req.headers.authorization!=="Bearer "+token){
    console.log("REST_REJECTED");
    return res.writeHead(401).end('{"error":"unauthorized"}');
  }
  if(mode==="timeout"){
    console.log("REST_STALLED");
    return setTimeout(()=>res.destroy(),5000);
  }
  try {
    let text="";
    for await(const chunk of req)text+=chunk;
    const body=JSON.parse(text);
    const result=req.url==="/pipeline"?body.map(run):run(body);
    if([result].flat().some(r=>Object.hasOwn(r,"result"))) console.log("REDIS_EXECUTED");
    res.end(JSON.stringify(result));
  }catch{res.writeHead(500).end('{"error":"fixture command failure"}')}
}).listen(19726,"127.0.0.1");
relay(host,async()=>{
  if(mode==="disconnected"){
    console.log("DISCONNECTED");
    throw Error("fixture egress down");
  }
  return connect(19726,"127.0.0.1");
}).listen(19725,"127.0.0.1");
