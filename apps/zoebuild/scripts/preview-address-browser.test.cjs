// Offline Chromium fixture. Use the workspace's existing browser and compiler.
const assert=require("node:assert/strict");
const {join}=require("node:path");
const {test}=require("node:test");
const app=join(__dirname,"..");
const {chromium}=require(require.resolve("@playwright/test",{paths:[join(app,"../web")]}));
const tsx=require.resolve("tsx",{paths:[join(app,"../runner")]});
const {buildSync}=require(require.resolve("esbuild",{paths:[tsx]}));
const bundle=(contents,platform)=>buildSync({
  stdin:{contents,loader:"tsx",resolveDir:app},bundle:true,write:false,platform,
  define:{"process.env.NODE_ENV":'"production"'},
}).outputFiles[0].text;

test("nested, optional and splat navigation reaches the protected iframe and synchronizes its address",async()=>{
 const fixture=bundle(`
  import {injectNativeIframeHmrBootstrap} from "./src/lib/build/reactPreviewDevelopmentNativeIframeHmr";
  import {registeredTanstackPreviewRoutes} from "./src/lib/build/tanstackPreviewPageCatalog";
  const routes=registeredTanstackPreviewRoutes(["users/$userId/orders/$orderId","{-$lang}/docs/$"].map(name=>({
    kind:"file",path:"src/routes/"+name+".tsx",content:'createFileRoute("/'+name+'")({component:Page})'
  })));
  module.exports={routes,html:injectNativeIframeHmrBootstrap("<html><head></head><body>fixture</body></html>","https://editor.invalid",1)};
 `,"node");
 const target={exports:{}};
 new Function("module","require",fixture)(target,require);
 const {routes,html}=target.exports;
 const editor=bundle(`
  import React,{useState} from "react";
  import {createRoot} from "react-dom/client";
  import {PreviewAddressBar} from "../../packages/learner-workspace/src/runner/components/RemoteWebPreview";
  const frame=document.querySelector("iframe");
  window.addEventListener("message",function ready(e){
    if(e.source!==frame.contentWindow||e.origin!=="https://app.invalid"||e.data.kind!=="zoebuild-hmr-iframe-ready")return;
    window.removeEventListener("message",ready);
    const {port1,port2}=new MessageChannel();
    function App(){
      const [path,setPath]=useState("/");
      port1.onmessage=({data})=>{if(data.kind==="navigation-state")setPath(data.route)};
      return <PreviewAddressBar routes={${JSON.stringify(routes)}} path={path}
        onNavigate={route=>port1.postMessage({kind:"navigation-command",action:"navigate",route})}/>;
    }
    createRoot(document.querySelector("main")).render(<App/>);
    frame.contentWindow.postMessage({kind:"zoebuild-hmr-port",nonce:e.data.nonce},e.origin,[port2]);
    port1.postMessage({kind:"open",generation:1});
  });
  frame.src="https://app.invalid/";
 `,"browser");
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(url==="https://app.invalid/")return route.fulfill({contentType:"text/html",body:html});
    if(url==="https://editor.invalid/")return route.fulfill({contentType:"text/html",body:"<main></main><iframe></iframe>"});
    return route.abort();
  });
  await page.goto("https://editor.invalid/");
  await page.addScriptTag({content:editor});
  const bar=page.getByRole("combobox");
  async function check(path){
    await page.waitForFunction(path=>document.querySelector('input[role=combobox]').value===path,path);
    assert.equal(page.frames()[1].url(),"https://app.invalid"+path);
  }
  await bar.click();
  await page.getByText("/users/[userId]/orders/[orderId]",{exact:true}).click();
  await page.getByPlaceholder("userId").fill("a b");
  await page.getByPlaceholder("orderId").fill("one&two");
  await page.getByRole("button",{name:"Open page"}).click();
  await check("/users/a%20b/orders/one%26two");
  await bar.click();
  await page.getByText("/[[lang]]/docs/[..._splat]",{exact:true}).click();
  await page.getByPlaceholder("path/to/page").fill("one/two words");
  await page.getByPlaceholder("path/to/page").press("Enter");
  await check("/docs/one/two%20words");
  await bar.click();
  await bar.fill("/fr/docs/manual?page=2#details");
  await bar.press("Enter");
  await check("/fr/docs/manual?page=2#details");
  await page.frames()[1].evaluate(()=>history.back());
  await check("/docs/one/two%20words");
 }finally{await browser.close();}
});
