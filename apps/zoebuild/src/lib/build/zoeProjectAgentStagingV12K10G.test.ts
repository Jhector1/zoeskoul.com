import {describe, expect, it} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {runZoeProjectAgent, ZoeProjectAgentError} from "../../../tests/agentFixture";

function workspace(files: Record<string,string>): WorkspaceStateV2 {
  const nodes: Record<string,unknown>[] = [];
  const dirs = new Map<string,string>();
  for (const [path,content] of Object.entries(files)) {
    const parts = path.split("/");
    let parentId: string|null = null;
    for (let i=0;i<parts.length-1;i++) {
      const name=parts.slice(0,i+1).join("/");
      if (!dirs.has(name)) {
        const id=`dir:${name}`;
        nodes.push({id,kind:"folder",name:parts[i],parentId,createdAt:1,updatedAt:1});
        dirs.set(name,id);
      }
      parentId=dirs.get(name)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:parts.at(-1),parentId,
      content,createdAt:1,updatedAt:1});
  }
  return {version:2,language:"web",nodes,openTabs:[],activeFileId:null,entryFileId:null,
    stdin:"",expanded:[],leftPct:25} as unknown as WorkspaceStateV2;
}

function action(kind:string, props:Record<string,unknown>={}) {
  return JSON.stringify({kind,path:"",query:"",prefix:"",offset:0,limit:24000,
    summary:"",edits:[],patches:[],...props});
}
async function run(files:Record<string,string>, responses:string[]) {
  const prompts:string[]=[];
  const result=await runZoeProjectAgent({workspace:workspace(files),
    userRequest:"Consolidate layouts",conversation:[],system:"Preserve routes",
    project:{title:"Forma",stackId:"react-vite-v1",sourceVersion:12,activePath:null},
    maxSteps:responses.length,
    generate:async(request,index)=>{prompts.push(request.user);return {text:responses[index]!};},
  });
  return {result,prompts};
}

describe("V12K10G paid agent step staging and exact patches",()=>{
  it("stages a new shared component and patches large pages without reprinting full sources",async()=>{
    const large="X".repeat(26000);
    const app=`<header>old brand</header>${large}<footer>old footer</footer>`;
    const flow=[
      action("list"),
      action("read",{path:"src/App.tsx"}),
      action("read",{path:"src/App.tsx",offset:24000,limit:24000}),
      action("stage",{edits:[{path:"src/components/SiteHeader.tsx",create:true,content:"export default function SiteHeader(){return <header>brand</header>}"}]}),
      action("patch",{patches:[
        {path:"src/App.tsx",before:"<header>old brand</header>",after:"<SiteHeader />"},
        {path:"src/App.tsx",before:"<footer>old footer</footer>",after:"<SiteFooter />"},
      ]}),
      action("propose",{summary:"Shared layout without changing page content"}),
    ];
    const {result,prompts}=await run({"src/App.tsx":app},flow);
    const edits=JSON.parse(result.text).edits as Array<{path:string;content:string;create:boolean}>;
    expect(edits).toHaveLength(2);
    expect(edits.find(e=>e.path==="src/App.tsx")?.content)
      .toBe(`<SiteHeader />${large}<SiteFooter />`);
    expect(edits.find(e=>e.path==="src/components/SiteHeader.tsx")?.create).toBe(true);
    expect(result.fullyReadPaths).toContain("src/App.tsx");
    expect(prompts[5]).not.toContain(large);
  });

  it("rejects editing files before complete read without staging partial writes",async()=>{
    const source="A".repeat(26000);
    const {result,prompts}=await run({"src/App.tsx":source},[
      action("read",{path:"src/App.tsx"}),
      action("patch",{patches:[{path:"src/App.tsx",before:"AAAA",after:"changed"}]}),
      action("propose",{summary:"No complete source edit"}),
    ]);
    expect(JSON.parse(result.text).edits).toEqual([]);
    expect(prompts[2]).toContain("EXISTING_SOURCE_NOT_FULLY_READ");
  });

  it("does not partially stage a multi-patch action with an ambiguous anchor",async()=>{
    const source="HEADER middle HEADER";
    const {result,prompts}=await run({"src/App.tsx":source},[
      action("read",{path:"src/App.tsx"}),
      action("patch",{patches:[
        {path:"src/App.tsx",before:"middle",after:"updated"},
        {path:"src/App.tsx",before:"HEADER",after:"NEW"},
      ]}),
      action("propose",{summary:"Cannot safely patch ambiguous source"}),
    ]);
    expect(JSON.parse(result.text).edits).toEqual([]);
    expect(prompts[2]).toContain("PATCH_ANCHOR_AMBIGUOUS");
  });

  it("consolidates repeated patches to one staged file without changing the saved snapshot",async()=>{
    const source="<header>A</header><footer>B</footer>";
    const ws=workspace({"src/App.tsx":source});
    const responses=[action("read",{path:"src/App.tsx"}),
      action("patch",{patches:[{path:"src/App.tsx",before:"<header>A</header>",after:"<Header/>"}]}),
      action("patch",{patches:[{path:"src/App.tsx",before:"<footer>B</footer>",after:"<Footer/>"}]}),
      action("propose",{summary:"Done"})];
    const result=await runZoeProjectAgent({workspace:ws,userRequest:"DRY",conversation:[],system:"DRY",
      project:{title:"Forma",stackId:"react-vite-v1",sourceVersion:12,activePath:null},maxSteps:4,
      generate:async(_r,i)=>({text:responses[i]!})});
    expect(JSON.parse(result.text).edits).toEqual([
      {path:"src/App.tsx",create:false,content:"<Header/><Footer/>"},
    ]);
    expect(ws.nodes.some(n=>n.kind==="file" && n.content===source)).toBe(true);
  });

  it("rejects malformed provider JSON without a hidden paid retry",async()=>{
    let count=0;
    await expect(runZoeProjectAgent({workspace:workspace({"src/App.tsx":"source"}),
      userRequest:"DRY",conversation:[],system:"DRY",maxSteps:4,
      project:{title:"Forma",stackId:"react-vite-v1",sourceVersion:12,activePath:null},
      generate:async()=>{count++;return {text:'{"kind":"list"'};},
    })).rejects.toMatchObject({name:"ZoeProjectAgentError",code:"AGENT_INVALID_RESPONSE"});
    expect(count).toBe(1);
  });
});


describe("AI3B staged candidate editing",()=>{
  it("reads and patches newly generated logic without granting snapshot read authority",async()=>{
    const file="src/lib/game.ts";
    const {result,prompts}=await run({"src/App.tsx":"original"},[
      action("read",{path:"src/App.tsx"}),
      action("stage",{edits:[{path:file,create:true,content:"export const score = 0;"}]}),
      action("read_staged",{path:file,offset:0,limit:24000}),
      action("patch",{patches:[{path:file,before:"score = 0",after:"score = 1"}]}),
      action("read_staged",{path:file}),
      action("propose",{summary:"Working game logic"}),
    ]);
    expect(JSON.parse(prompts[3]!).observations.at(-1).response).toMatchObject({source:"staged",create:true,content:"export const score = 0;"});
    expect(JSON.parse(prompts[5]!).observations.at(-1).response.content).toBe("export const score = 1;");
    expect(result.fullyReadPaths).toEqual(["src/App.tsx"]);
    expect(JSON.parse(result.text).edits).toEqual([{path:file,create:true,content:"export const score = 1;"}]);
  });
  it("discards only candidate changes and keeps the saved source readable",async()=>{
    const {result,prompts}=await run({"src/App.tsx":"saved","src/lib/logic.ts":"original"},[
      action("read",{path:"src/App.tsx"}),
      action("stage",{edits:[{path:"src/lib/game.ts",create:true,content:"draft"}]}),
      action("unstage",{path:"src/lib/game.ts"}),
      action("read_staged",{path:"src/lib/game.ts"}),
      action("unstage",{path:"src/lib/logic.ts"}),
      action("read",{path:"src/lib/logic.ts"}),
      action("propose",{summary:"No changes"}),
    ]);
    expect(JSON.parse(result.text).edits).toEqual([]);
    expect(JSON.parse(prompts[4]!).observations.at(-1).response.error).toBe("INVALID_PATH");
    expect(JSON.parse(prompts[5]!).observations.at(-1).response.error).toBe("INVALID_PATH");
    expect(JSON.parse(prompts[6]!).observations.at(-1).response.content).toBe("original");
  });
  it("bounds draft reads and rejects reading unstaged protected paths",async()=>{
    const file="src/lib/large.ts";
    const {result,prompts}=await run({"src/App.tsx":"saved",".env.local":"PRIVATE_DATA"},[
      action("read",{path:"src/App.tsx"}),
      action("stage",{edits:[{path:file,create:true,content:"a".repeat(25000)}]}),
      action("read_staged",{path:file,limit:24001}),
      action("read_staged",{path:file,limit:24000}),
      action("read_staged",{path:file,offset:24000,limit:24000}),
      action("read_staged",{path:".env.local"}),
      action("propose"),
    ]);
    expect(JSON.parse(prompts[3]!).observations.at(-1).response.error).toBe("INVALID_PAGE_SIZE");
    expect(JSON.parse(prompts[4]!).observations.at(-1).response.nextOffset).toBe(24000);
    expect(JSON.parse(prompts[5]!).observations.at(-1).response).toMatchObject({content:"a".repeat(1000),nextOffset:null});
    expect(prompts.join("")).not.toContain("PRIVATE_DATA");
    expect(result.fullyReadPaths).toEqual(["src/App.tsx"]);
  });
});


describe("V1 bounded application generation guidance",()=>{
  it("uses the existing staged workflow without changing the snapshot or adding a hidden retry",async()=>{
    const source="export default function App(){return null}";
    const ws=workspace({"src/App.tsx":source});
    const requests:string[]=[];
    const edits=[{path:"src/components/Catalog.tsx",create:true,content:"export default function Catalog(){return <main>Catalog</main>}"},
      {path:"src/App.tsx",create:false,content:"import Catalog from './components/Catalog'; export default function App(){return <Catalog/>}"}];
    const responses=[action("inspect",{prefix:"src/"}),action("stage",{edits:[edits[0]]}),action("stage",{edits:[edits[1]]}),action("propose",{summary:"Complete catalog"})];
    const result=await runZoeProjectAgent({workspace:ws,userRequest:"Implement a complete application",conversation:[],system:"Preserve architecture",
      project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:"src/App.tsx"},maxSteps:4,
      generate:async(request,index)=>{requests.push(request.system);return {text:responses[index]!};}});
    expect(requests).toHaveLength(4);
    expect(requests.every(system=>system.includes("small coherent batches per step") && system.includes("Return exactly one syntactically valid JSON object"))).toBe(true);
    expect(JSON.parse(result.text).edits).toEqual(edits);
    const originalFile = ws.nodes.find(n=>n.kind==="file" && n.name==="App.tsx");
    expect(originalFile?.kind === "file" ? originalFile.content : undefined).toBe(source);
  });
});


describe("V1 TanStack staged source policy feedback",()=>{
  it("reports a broken anchor before the final step and lets the agent repair the draft",async()=>{
    const path="src/routes/cart.tsx";
    const broken=`export const Route=createFileRoute('/cart')({component:()=> <a href="/checkout">Checkout</a>})`;
    const fixed=broken.replace('<a href="/checkout">Checkout</a>','<Link to="/checkout">Checkout</Link>');
    const ws=workspace({"src/routes/index.tsx":"export const Route=createFileRoute('/')({component:()=>null})"});
    const responses=[action("read",{path:"src/routes/index.tsx"}),action("stage",{edits:[{path,content:broken,create:true}]}),
      action("patch",{patches:[{path,before:'<a href="/checkout">Checkout</a>',after:'<Link to="/checkout">Checkout</Link>'}]}),
      action("propose",{summary:"Cart"})];
    const prompts:string[]=[];
    const result=await runZoeProjectAgent({workspace:ws,userRequest:"Add cart",conversation:[],system:"Preserve routes",
      project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:4,
      generate:async(request,index)=>{prompts.push(request.user);return {text:responses[index]!};},
      validateCandidate:({edits})=>edits[0]?.content===fixed?null:"BUILD_TANSTACK_SOURCE_UNSAFE"});
    expect(JSON.parse(prompts[2]!).observations.at(-1).response.sourcePolicyIssues).toEqual({code:"BUILD_TANSTACK_SOURCE_UNSAFE",paths:[path]});
    expect(JSON.parse(prompts[3]!).observations.at(-1).response.sourcePolicyIssues).toBeUndefined();
    expect(JSON.parse(result.text).edits).toEqual([{path,content:fixed,create:true}]);
    expect(prompts).toHaveLength(4);
    expect(ws.nodes.some(n=>n.name==="cart.tsx")).toBe(false);
  });
});
