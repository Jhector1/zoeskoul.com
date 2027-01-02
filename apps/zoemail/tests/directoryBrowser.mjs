// UI acceptance with synthetic transport. PostgreSQL policy is tested separately.
import {createRequire} from "node:module";
import {chromium,expect} from "@playwright/test";
const require=createRequire(import.meta.url);
const {build}=createRequire(require.resolve("tsx"))("esbuild");
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import "../../packages/ui-styles/colors.css";
  import {createRoot} from "react-dom/client";
  import {MailWorkspace} from "@zoeskoul/zoemail-ui";
  createRoot(document.querySelector("main")).render(<MailWorkspace {...window.props}/>);
`},define:{"process.env.NODE_ENV":'"production"'},bundle:true,write:false,jsx:"automatic",
  loader:{".woff":"dataurl",".woff2":"dataurl",".ttf":"dataurl",".svg":"dataurl",".eot":"dataurl"},outdir:"out"});
const content=ext=>bundle.outputFiles.find(x=>x.path.endsWith(ext)).text;
const browser=await chromium.launch({executablePath:process.env.ZOEMAIL_CHROMIUM});
try{
 for(const embedded of [false,true]){
  const page=await browser.newPage({viewport:{width:1300,height:840}});
  const owner=embedded?"beta":"alpha",other=embedded?"alpha":"beta";
  const origin=embedded?"https://build.example.org":"https://mail.example.org";
  const props=embedded?{projectId:owner,endpoint:"/api/zoemail/workspace"}:{};
  let stage="MAIL_PROVISIONING";
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:'<!DOCTYPE html><meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><main style="height:100vh"></main><script>window.props='+JSON.stringify(props)+'</script><script src="/ui.js"></script>'});
    if(url.pathname==="/ui.js")return route.fulfill({contentType:"text/javascript",body:content(".js")});
    if(url.pathname==="/ui.css")return route.fulfill({contentType:"text/css",body:content(".css")});
    if(url.pathname!==(props.endpoint??"/api/mail"))return route.abort();
    const input=route.request().postDataJSON();
    expect(input.projectId).toBe(props.projectId);
    expect(input.tenantId).toBeUndefined();
    if(stage)return route.fulfill({status:stage==="MAIL_PROVISIONING"?425:stage==="MAIL_SUBSCRIPTION_REQUIRED"?402:401,json:{error:stage}});
    return route.fulfill({json:{stamp:owner,result:{projects:[{id:owner,title:owner}],canConnect:true,
      boxes:[{id:owner,email:owner+"@example.org",health:"queued",permissions:["mail.read"],folders:[]}],
      letters:[],actions:[],more:false}}});
  });
  await page.goto(origin);
  await expect(page.getByText("Setting up ZoeMail")).toBeVisible();
  const screenshot=async key=>{if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/"+owner+"-"+key+".png"});};
  await screenshot("setup");
  stage="MAIL_SUBSCRIPTION_REQUIRED";
  await page.getByText("Retry",{exact:true}).click();
  await expect(page.getByText("Check your subscription")).toBeVisible();
  stage="";
  await page.getByText("Retry",{exact:true}).click();
  await expect(page.getByText(owner+"@example.org",{exact:false}).first()).toBeVisible();
  await expect(page.getByText(other+"@example.org",{exact:false})).toHaveCount(0);
  await screenshot("inbox");
  stage="MAIL_SESSION_EXPIRED";
  await page.reload();
  await expect(page.getByText("Welcome to ZoeMail")).toBeVisible();
  expect(errors).toEqual([]);
  console.log(owner,embedded?"embedded":"standalone","setup, restriction, queued mailbox, session expiration PASS");
  await page.close();
 }
}finally{await browser.close();}
