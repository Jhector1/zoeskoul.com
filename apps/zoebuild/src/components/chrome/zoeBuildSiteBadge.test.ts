import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {test} from "vitest";
import {zoeBuildSiteBadgeScript,ZOE_BUILD_LOGO_PATH} from "./zoeBuildBrand";

const editorOrigin="https://build.zoeskoul.com";
const preview=zoeBuildSiteBadgeScript({mode:"preview",editorOrigin,projectId:"project_1"});
const published=zoeBuildSiteBadgeScript({mode:"published",editorOrigin});
type ElementFixture={id:string;tag:string;style:{cssText:string};children:ElementFixture[];shadow?:ElementFixture;href?:string;target?:string;src?:string;textContent?:string;referrerPolicy?:string;rel?:string;attrs:Record<string,string>;append:(...nodes:ElementFixture[])=>void;attachShadow:()=>ElementFixture;setAttribute:(k:string,v:string)=>void;addEventListener:()=>void;remove:()=>void};
function fixture(framed=false){
 const make=(tag:string):ElementFixture=>{
  const node:ElementFixture={id:"",tag,style:{cssText:""},children:[],attrs:{},append(...nodes){node.children.push(...nodes);},attachShadow(){return node.shadow=make("shadow");},setAttribute(k,v){node.attrs[k]=v;},addEventListener(){},remove(){}};
  return node;
 };
 const body=make("body"),self={},window={self,top:framed?{}:self},document={body,readyState:"complete",currentScript:make("script"),createElement:make,getElementById:(id:string)=>body.children.find(n=>n.id===id)};
 const run=(script:string)=>runInNewContext(script.slice(script.indexOf(">")+1,-9),{document,window,requestAnimationFrame:(fn:()=>void)=>fn()});
 return {body,run};
}
test("preview mark is external-only, exact editor link and logo, and idempotent",()=>{
 const framed=fixture(true);framed.run(preview);assert.equal(framed.body.children.length,0);
 const f=fixture();f.run(preview);f.run(preview);assert.equal(f.body.children.length,1);
 const host=f.body.children[0]!,shadow=host.shadow!;
 const anchor=shadow.children.find(n=>n.tag==="a")!;
 assert.equal(anchor.href,editorOrigin+"/en/projects/project_1");assert.equal(anchor.target,"_self");
 assert.equal(anchor.children[0]?.src,editorOrigin+ZOE_BUILD_LOGO_PATH);assert.equal(anchor.children[0]?.referrerPolicy,"no-referrer");
 assert.equal(anchor.children[1]?.textContent,"Edit with ZoeBuild");assert.match(shadow.children[0]!.textContent!,/background:#c6ff32/);
});
test("published mark points to the product, not a private project",()=>{
 const f=fixture();f.run(published);const a=f.body.children[0]!.shadow!.children.find(n=>n.tag==="a")!;
 assert.equal(a.href,editorOrigin);assert.equal(a.target,"_blank");assert.equal(a.rel,"noopener noreferrer");assert.equal(a.children[1]?.textContent,"Built with ZoeBuild");assert.ok(!published.includes("project_1"));
});
test("badge inputs cannot inject markup or an unsafe editor URL",()=>{
 for(const origin of ["http://example.com","https://evil.example/path","https://user@evil.example","https://evil.example/?x=1"])assert.throws(()=>zoeBuildSiteBadgeScript({mode:"preview",editorOrigin:origin,projectId:"project_1"}));
 assert.throws(()=>zoeBuildSiteBadgeScript({mode:"preview",editorOrigin,projectId:"</script><script>"}));
});
