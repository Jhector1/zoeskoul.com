import { describe, expect, it } from "vitest";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { runZoeProjectAgent } from "../../../tests/agentFixture";

function fixture(files: Record<string,string>): WorkspaceStateV2 {
  const nodes: Record<string,unknown>[] = [];
  const folders = new Map<string,string>();
  for (const [path,content] of Object.entries(files)) {
    const parts=path.split("/"); let parentId:string|null=null;
    for (let i=0;i<parts.length-1;i++) {
      const key=parts.slice(0,i+1).join("/");
      if (!folders.has(key)) { folders.set(key,`folder:${key}`);
        nodes.push({id:`folder:${key}`,kind:"folder",name:parts[i],parentId}); }
      parentId=folders.get(key)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:parts.at(-1),parentId,content});
  }
  return {nodes} as unknown as WorkspaceStateV2;
}
const project={title:"Fixture",stackId:"tanstack-start-v1",sourceVersion:8,activePath:"src/routes/a.tsx"};
const target="src/routes/z.tsx";
const requestedPage={path:target,url:"/z",exists:true};
const initialInspection={preferredPath:target,requestedPage};
const propose=(edits:unknown[]=[],patches:unknown[]=[])=>({text:JSON.stringify({kind:"propose",path:"",query:"",prefix:"",offset:0,limit:0,summary:"Fixture",edits,patches,reads:[]})});
const defaults={project,userRequest:"Update the selected page",conversation:[],system:"Fixture"};
describe("AI5G7B targeted initial inspection",()=>{
  it("finds the selected route beyond the first inventory page and reads all 26k characters in one model step",async()=>{
    const content="A".repeat(26_000)+"UNIQUE";
    const files=Object.fromEntries(Array.from({length:90},(_,i)=>[`src/components/a${i}.tsx`,"x".repeat(2000)]));
    const workspace=fixture({...files,[project.activePath]:"home",[target]:content});
    let calls=0;
    const result=await runZoeProjectAgent({...defaults,workspace,initialInspection,generate:async request=>{
      calls++;const body=JSON.parse(request.user);
      expect(body.initialInventory.entries).toHaveLength(80);
      expect(body.initialInventory.entries.some((e:{path:string})=>e.path===target)).toBe(false);
      expect(body.requestedPage).toEqual(requestedPage);
      expect(body.prefetchedSources[0]).toMatchObject({path:target,content});
      expect(body.fullyReadPaths).toContain(target);
      expect(body.prefetchedSources.reduce((n:number,f:{content:string})=>n+f.content.length,0)).toBeLessThanOrEqual(32_000);
      return propose([],[{path:target,before:"UNIQUE",after:"UPDATED"}]);
    }});
    expect(calls).toBe(1);expect(result.steps).toBe(1);
    expect(JSON.parse(result.text).edits[0]).toMatchObject({path:target,content:"A".repeat(26_000)+"UPDATED",create:false});
  });
  it("prefers direct relative imports without exposing protected paths",async()=>{
    const workspace=fixture({[target]:"import './z.css'; import '../.env';",[project.activePath]:"home",
      "src/routes/z.css":".banner {}","src/.env":"private", "src/components/a.tsx":"x".repeat(30_000)});
    await runZoeProjectAgent({...defaults,workspace,initialInspection,generate:async request=>{
      const body=JSON.parse(request.user);
      expect(body.prefetchedSources.slice(0,3).map((f:{path:string})=>f.path)).toEqual([target,project.activePath,"src/routes/z.css"]);
      expect(request.user).not.toContain('"path":"src/.env"');
      return propose();
    }});
  });
  it("does not mark over-budget source as inspected or authorize a patch against it",async()=>{
    const workspace=fixture({[target]:"x".repeat(33_000),[project.activePath]:"home"});
    let calls=0;
    await runZoeProjectAgent({...defaults,workspace,initialInspection,generate:async request=>{
      const body=JSON.parse(request.user);calls++;
      expect(body.fullyReadPaths).not.toContain(target);
      if(calls===1)return propose([{path:target,content:"changed",create:false}]);
      expect(body.observations.at(-1).response.reason).toBe("EXISTING_SOURCE_NOT_FULLY_READ");
      return propose();
    }});
    expect(calls).toBe(2);
  });
  it("keeps the existing non-experiment model request unchanged",async()=>{
    const workspace=fixture({[target]:"x".repeat(26_000),[project.activePath]:"home"});
    await runZoeProjectAgent({...defaults,workspace,generate:async request=>{
      const body=JSON.parse(request.user);
      expect(body).not.toHaveProperty("requestedPage");
      expect(body.fullyReadPaths).not.toContain(target);
      expect(body.prefetchedSources[0].path).toBe(project.activePath);
      return propose();
    }});
  });
});
