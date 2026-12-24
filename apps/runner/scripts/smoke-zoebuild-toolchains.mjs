// Offline Linux integration probe. Only use with a disposable copy of the
// registered starter. No account, publication, provider or Runner credentials.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { cp, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const [starter, commandFile, workerFile] = process.argv.slice(2);
const adapters = JSON.parse(await readFile(commandFile, "utf8"));
const origin = "http://127.0.0.1:5173";
async function waitForRoute(path, expected) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    try {
      const res = await fetch(origin + path, {signal: AbortSignal.timeout(5000)});
      if (expected === null ? res.status === 404 : res.ok && (await res.text()).includes(expected)) return true;
    } catch {}
    await delay(200);
  }
  return false;
}
async function smoke(adapter) {
  const root = await mkdtemp(join(tmpdir(), "zb-smoke-"));
  const result = {tool: adapter.name, errors: [], sockets: [], frames: []};
  let server, worker, browser;
  try {
    await cp(starter, root, {recursive:true, verbatimSymlinks:true});
    const [exe,...args] = adapter.preview.map(arg => arg.replace("/workspace/",root+"/"));
    server = spawn(exe,args,{cwd:root,detached:true,stdio:["ignore","ignore","inherit"],
      env:{...process.env,ZOEBUILD_PREVIEW_HMR_ENABLED:"true"}});
    if (!await waitForRoute("/", "Welcome to My Website")) throw Error("SSR unavailable");
    // Verify the Runner's real private WS worker separately from the browser.
    worker = spawn("python3",[workerFile],{cwd:root});
    createInterface({input:worker.stdout}).on("line",line=>{
      const {event,data}=JSON.parse(line);
      if (event==="ready") result.workerReady=true;
      if (event==="text" && result.frames.length<20) {
        const frame=Buffer.from(data,"base64").toString();
        try { result.frames.push(JSON.parse(frame).type); }
        catch { result.frames.push(frame.slice(0,24)); }
      }
    });
    worker.stdin.write(JSON.stringify({path:adapter.hmrPath})+"\n");
    browser = await chromium.launch({timeout:90000});
    const page = await browser.newPage();
    page.setDefaultTimeout(60000);
    page.on("pageerror",err=>result.errors.push(err.message.slice(0,160)));
    page.on("websocket",socket=>result.sockets.push(new URL(socket.url()).pathname));
    await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await page.goto(origin,{waitUntil:"networkidle"});
    await page.evaluate(()=>{window.probeDocument=true;});
    await page.getByText("Discover more").click();
    await page.locator("h1").getByText("About My Website").or(page.getByRole("heading",{name:"About My Website"})).first().waitFor();
    result.clientNavigation=await page.evaluate(()=>window.probeDocument===true);
    const about=join(root,"src/routes/about.tsx");
    const before=await readFile(about,"utf8");
    const start=Date.now();
    await writeFile(about,before.replace("About {site.name}","Edited {site.name}"));
    await page.getByRole("heading",{name:"Edited My Website"}).waitFor();
    result.editMs=Date.now()-start;
    result.sameDocument=await page.evaluate(()=>window.probeDocument===true);
    const route=join(root,"src/routes/catalog.$id.tsx");
    await writeFile(route,"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/catalog/$id')({component:()=> <main>Catalog product</main>})");
    result.added=await waitForRoute("/catalog/42","Catalog product");
    await rm(route);
    result.deleted=await waitForRoute("/catalog/42",null);
    if (!result.workerReady || !result.added || !result.deleted || !result.clientNavigation || result.errors.length) process.exitCode=1;
  } catch(error) { result.failure=error.message.slice(0,250);process.exitCode=1; }
  finally {
    await browser?.close();
    worker?.stdin.end();
    if(server?.pid && server.exitCode===null) {
      try {process.kill(-server.pid,"SIGTERM");} catch {}
      for(let i=0;i<40&&server.exitCode===null&&!server.signalCode;i++)await delay(100);
      try {process.kill(-server.pid,"SIGKILL");} catch {}
    }
    await rm(root,{recursive:true,force:true});
    console.log(JSON.stringify(result));
  }
}
for (const adapter of Object.values(adapters)) await smoke(adapter);
