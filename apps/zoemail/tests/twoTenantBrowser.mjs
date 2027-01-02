// Disposable two-user acceptance. The static shell and signed-in user are
// supplied by the fixture. All workspace responses come from tenant processes.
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
export async function run(request){
const browser=await chromium.launch({executablePath:process.env.ZOEMAIL_CHROMIUM});
try{
  for(const user of ["alpha","beta"]){
    const other=user==="alpha"?"beta":"alpha";
    for(const embedded of [false,true]){
      const page=await browser.newPage({viewport:{width:1300,height:840}});
      const project=embedded?user:null;
      const props=embedded?{projectId:user,endpoint:"/api/zoemail/workspace"}:{};
      const origin=embedded?"https://build.example.org":"https://mail.example.org";
      const errors=[];
      page.on("pageerror",error=>errors.push(error.message));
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
        const response=await request(user,project,input);
        if(response.status!==200)errors.push([user,input.action,response.status,response.json.error]);
        return route.fulfill(response);
      });
      await page.goto(origin);
      const check=async()=>{
        await expect(page.getByText(user+"@example.org",{exact:false}).first()).toBeVisible({timeout:100000});
        await expect(page.getByText(other+"@example.org",{exact:false})).toHaveCount(0);
      };
      await check();
      await page.reload();
      await check();
      const mode=embedded?"embedded":"standalone";
      if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/"+user+"-"+mode+".png"});
      const denied=embedded?await request(user,other,{action:"list",projectId:other}):
        await request(user,null,{action:"list"},{business:"mail-"+other});
      expect(denied.status).toBe(403);
      expect(errors).toEqual([]);
      console.log(user,mode,"inbox, reload, foreign scope rejection PASS");
      await page.close();
    }
  }
  for(const user of ["alpha","beta"]){
    expect((await request(user,null,{}, {logout:true})).json).toBe(true);
    for(const project of [null,user])expect((await request(user,project,{action:"list"})).status).toBe(401);
  }
  console.log("Both revoked browser leases rejected on both surfaces PASS");
}finally{await browser.close();}
}

if(process.env.ZOEMAIL_DOCKER_FIXTURE==="1"){
  await run(async(user,project,input,extra={})=>{
    const response=await fetch("http://127.0.0.1:54924/",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(90000),
      body:JSON.stringify({user,project,input,...extra})
    });
    return {status:response.status,json:await response.json()};
  });
}
