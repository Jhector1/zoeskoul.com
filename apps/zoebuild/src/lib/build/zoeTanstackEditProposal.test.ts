import { REGISTERED_FULLSTACK_MANIFEST } from "@zoeskoul/build-preparation";
import { describe, expect, it } from "vitest";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { prepareTanstackReviewedEdit, resolveTanstackIntentPagePath, resolveTanstackRequestedPage, tanstackExistingPageScope, zoeTanstackEditRuntimeGate } from "./zoeTanstackEditProposal";

function fixture(files: Record<string,string>): WorkspaceStateV2 {
  const nodes: Record<string,unknown>[] = [];
  const folders = new Map<string,string>();
  for (const [path,content] of Object.entries(files)) {
    const bits=path.split("/");let parentId:string|null=null;
    for (let i=0;i<bits.length-1;i++) {
      const k=bits.slice(0,i+1).join("/");
      if (!folders.has(k)) { const id=`folder:${k}`;folders.set(k,id);
        nodes.push({id,kind:"folder",name:bits[i],parentId,createdAt:1,updatedAt:1}); }
      parentId=folders.get(k)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:bits.at(-1),parentId,content,createdAt:1,updatedAt:1});
  }
  const activeFileId="file:src/routes/index.tsx";
  return {version:2,language:"web",nodes,activeFileId,entryFileId:activeFileId,
    openTabs:[activeFileId],expanded:["folder:src"],stdin:"",leftPct:25} as unknown as WorkspaceStateV2;
}
const page=(url:string,s:string)=>`import {createFileRoute} from '@tanstack/react-router'; export const Route = createFileRoute('${url}')({component:()=> <main>${s}</main>});`;
const files=()=>({
  "src/router.tsx":"export const router = {}",
  "src/routes/__root.tsx":"export const Route = {}",
  "src/routes/index.tsx":page("/","Home"),
  "src/routes/blog/index.tsx":page("/blog","Blog"),
  "src/routes/api.orders.ts":"server handler",
  "src/server/checkout.server.ts":"secret service",
  "src/components/Header.tsx":"export function Header(){return <header/>}",
});
const ws=()=>fixture(files());
const editable=(path:string,content:string)=>({path,content,create:false});

describe("P3B7E4B1 trusted TanStack edit review assembly",()=>{
  it("resolves existing file routes and safe newly requested pages",()=>{
    expect(resolveTanstackRequestedPage(ws(),"/")).toEqual({path:"src/routes/index.tsx",url:"/",exists:true});
    expect(resolveTanstackRequestedPage(ws(),"/blog")).toEqual({path:"src/routes/blog/index.tsx",url:"/blog",exists:true});
    expect(resolveTanstackRequestedPage(ws(),"/contact")).toEqual({path:"src/routes/contact.tsx",url:"/contact",exists:false});
    expect(resolveTanstackRequestedPage(ws(),"/docs/getting-started")).toEqual({path:"src/routes/docs/getting-started.tsx",url:"/docs/getting-started",exists:false});
    const nested=fixture({...files(),"src/routes/policies.terms-of-service.tsx":page("/policies/terms-of-service","Terms")});
    expect(resolveTanstackRequestedPage(nested,"/policies/terms-of-service")).toEqual({path:"src/routes/policies.terms-of-service.tsx",url:"/policies/terms-of-service",exists:true});
    for (const route of ["/api/orders","/server","/auth","/$id","/BLOG","/blog?x=1","/blog//foo","/blog/../admin", "//evil"])
      expect(()=>resolveTanstackRequestedPage(ws(),route)).toThrow();
  });
  it("does not turn a missing semantic route into mandatory creation for an ordinary edit",()=>{
    const url="/policies/terms-of-service";
    const css="src/components/layout-polish.css";
    const workspace=fixture({...files(),[css]:".terms { margin: 1rem; }"});
    const scope=resolveTanstackIntentPagePath(workspace,url,false);
    expect(scope).toBe("none");
    expect(resolveTanstackIntentPagePath(workspace,url,true)).toBe(url);
    expect(resolveTanstackIntentPagePath(workspace,"/blog",false)).toBe("/blog");
    const candidate={workspace,baseVersion:7,summary:"Improve Terms spacing",fullyInspectedPaths:[css],drafts:[editable(css,".terms { margin: 2rem; }")]};
    expect(prepareTanstackReviewedEdit({...candidate,requestedPage:scope==="none"?null:scope}).edits[0]?.path).toBe(css);
    expect(()=>prepareTanstackReviewedEdit({...candidate,requestedPage:url})).toThrow();
    expect(()=>resolveTanstackIntentPagePath(workspace,"/api/orders",false)).toThrow();
  });
  it("accepts existing-page changes through imported components, stylesheets and shared layout",()=>{
    const workspace=fixture({
      "src/router.tsx":"export const router = {}",
      "src/routes/__root.tsx":"import {SiteLayout} from '../layouts/SiteLayout'; import styles from '../styles.css?url'; export const Route = {};",
      "src/routes/index.tsx":"import {createFileRoute} from '@tanstack/react-router'; import {Header} from '../components/Header'; import {HomeCard} from '../components/HomeCard'; export const Route = createFileRoute('/')({component:()=> <main><Header/><HomeCard/></main>});",
      "src/routes/blog/index.tsx":page("/blog","Blog"),
      "src/layouts/SiteLayout.tsx":"import {SiteHeader} from '../components/SiteHeader'; export function SiteLayout(){return <SiteHeader/>}",
      "src/components/Header.tsx":"export function Header(){return <header/>}",
      "src/components/HomeCard.tsx":"import './home-card.css'; export function HomeCard(){return <section/>}",
      "src/components/home-card.css":".home{padding:1rem}",
      "src/components/SiteHeader.tsx":"import {site} from '../data/site'; export function SiteHeader(){return <header>{site.name}</header>}",
      "src/data/site.ts":"export const site={name:'Home'}",
      "src/styles.css":"body{margin:0}",
      "src/components/Unrelated.tsx":"export const Unrelated=()=> <div/>",
    });
    // The route file imports the component, a component imports a stylesheet,
    // and __root.tsx imports the shared layout and global stylesheet.
    const allowed=["src/components/Header.tsx","src/components/HomeCard.tsx","src/components/home-card.css",
      "src/components/SiteHeader.tsx","src/data/site.ts","src/styles.css","src/layouts/SiteLayout.tsx"];
    for(const path of allowed){
      expect(tanstackExistingPageScope(workspace,"src/routes/index.tsx").has(path)).toBe(true);
      const content=path.endsWith(".css")?`.reviewed { padding: 2rem }`:`export const reviewedValue = 1;`;
      const draft={path,content,create:false};
      expect(prepareTanstackReviewedEdit({workspace,baseVersion:4,summary:"Update page",requestedPage:"/",
        fullyInspectedPaths:[path],drafts:[draft]}).edits[0]?.path).toBe(path);
    }
    // A file that is not imported by the requested page (or its shared root)
    // remains an invalid target for that page.
    expect(()=>prepareTanstackReviewedEdit({workspace,baseVersion:4,summary:"Update blog",requestedPage:"/",
      fullyInspectedPaths:["src/components/Unrelated.tsx"],drafts:[editable("src/components/Unrelated.tsx","export const Unrelated=()=> <span/>")]})).toThrow(expect.objectContaining({code:"BUILD_EDIT_PAGE_NOT_CREATED"}));
    expect(()=>prepareTanstackReviewedEdit({workspace,baseVersion:4,summary:"Update blog",requestedPage:"/blog",
      fullyInspectedPaths:["src/components/Header.tsx"],drafts:[editable("src/components/Header.tsx","export function Header(){return <nav/>}")]})).toThrow(expect.objectContaining({code:"BUILD_EDIT_PAGE_NOT_CREATED"}));
    // Genuine new-page creation still requires creating the exact route file.
    expect(()=>prepareTanstackReviewedEdit({workspace,baseVersion:4,summary:"Add contact",requestedPage:"/contact",
      fullyInspectedPaths:["src/components/Header.tsx"],drafts:[editable("src/components/Header.tsx","export function Header(){return <nav/>}")]})).toThrow(expect.objectContaining({code:"BUILD_EDIT_PAGE_NOT_CREATED"}));
    expect(prepareTanstackReviewedEdit({workspace,baseVersion:4,summary:"Add contact",requestedPage:"/contact",
      fullyInspectedPaths:["src/components/Header.tsx"],drafts:[{path:"src/routes/contact.tsx",content:page("/contact","Contact"),create:true}],
    }).edits[0]?.create).toBe(true);
  });
  it("prepares a reviewed existing page with server-owned hashes, leaving source unchanged",()=>{
    const original=ws();const before=original.nodes.find(n=>n.kind==="file" && n.name==="index.tsx")!;
    const proposal=prepareTanstackReviewedEdit({workspace:original,baseVersion:8,summary:"Update home",
      requestedPage:"/",fullyInspectedPaths:["src/routes/index.tsx"],
      drafts:[editable("src/routes/index.tsx",page("/","Updated"))]});
    expect(proposal.baseVersion).toBe(8);
    expect(proposal.edits).toHaveLength(1);
    expect(proposal.edits[0]?.beforeSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(proposal.edits[0]?.afterPreview).toContain("Updated");
    expect((before as {content:string}).content).toContain("Home");
    expect(proposal.summary).toContain("Production build and browser rendering are not verified.");
  });
  it("can propose a new static route and reusable component atomically",()=>{
    const proposal=prepareTanstackReviewedEdit({workspace:ws(),baseVersion:3,summary:"Add contact",
      requestedPage:"/contact",fullyInspectedPaths:["src/routes/index.tsx"],drafts:[
        {path:"src/routes/contact.tsx",content:page("/contact","Contact"),create:true},
        {path:"src/components/ContactCard.tsx",content:"export const ContactCard=()=> <aside>Contact</aside>",create:true},
      ]});
    expect(proposal.edits).toHaveLength(2);
    expect(proposal.edits.every(e=>e.create===true)).toBe(true);
  });
  it("rejects blind edits, misleading routes, unsafe files, and wrong requested pages",()=>{
    const input={workspace:ws(),baseVersion:3,summary:"Edit",fullyInspectedPaths:["src/routes/index.tsx"]};
    expect(()=>prepareTanstackReviewedEdit({...input,drafts:[editable("src/components/Header.tsx","changed")]})).toThrow();
    expect(()=>prepareTanstackReviewedEdit({...input,fullyInspectedPaths:[],drafts:[editable("src/routes/index.tsx",page("/","OK"))]})).toThrow();
    expect(()=>prepareTanstackReviewedEdit({...input,drafts:[{path:"src/server/private.ts",content:"bad",create:true}]})).toThrow();
    expect(()=>prepareTanstackReviewedEdit({...input,drafts:[{path:"src/routes/api.orders.tsx",content:page("/api/orders","Bad"),create:true}]})).toThrow();
    expect(()=>prepareTanstackReviewedEdit({...input,drafts:[{path:"src/routes/contact.tsx",content:page("/wrong","Oops"),create:true}]})).toThrow();
    expect(()=>prepareTanstackReviewedEdit({...input,requestedPage:"/contact",drafts:[editable("src/routes/index.tsx",page("/","OK"))]})).toThrow();
  });
  it("rejects retired stacks without suppressing the verified TanStack edit flow",()=>{
    expect(zoeTanstackEditRuntimeGate("tanstack-start-v1")).toBeNull();
    expect(zoeTanstackEditRuntimeGate("react-vite-v1")).toMatchObject({status:422,code:"BUILD_EDIT_STACK_UNSUPPORTED"});
    expect(zoeTanstackEditRuntimeGate(null)).toMatchObject({status:422,code:"BUILD_EDIT_STACK_UNSUPPORTED"});
  });
});


describe("authoritative draft operation classification",()=>{
  it("repairs misleading model flags using the owned base, without editing the base",()=>{
    const workspace=ws();
    const original=structuredClone(workspace);
    const drafts=[
      {path:"src/routes/index.tsx",content:page("/","Store"),create:true},
      {path:"src/components/Cart.tsx",content:"export const Cart=()=> <aside>Cart</aside>",create:false},
    ];
    const proposal=prepareTanstackReviewedEdit({workspace,baseVersion:2,summary:"Store",drafts,
      fullyInspectedPaths:["src/routes/index.tsx"],requestedPage:"/"});
    expect(proposal.edits[0]).toMatchObject({path:drafts[0]!.path,beforePreview:page("/","Home"),content:drafts[0]!.content});
    expect(proposal.edits[0]?.create).toBeUndefined();
    expect(proposal.edits[1]?.create).toBe(true);
    expect(workspace).toEqual(original);
    expect(drafts[0]?.create).toBe(true);
  });
  it("does not let a create flag bypass inspection or replace protected source",()=>{
    const base={workspace:ws(),baseVersion:2,summary:"Store",fullyInspectedPaths:["src/routes/blog/index.tsx"]};
    expect(()=>prepareTanstackReviewedEdit({...base,drafts:[{path:"src/routes/index.tsx",content:page("/","Store"),create:true}]})).toThrow(expect.objectContaining({code:"BUILD_EDIT_INSPECTION_REQUIRED"}));
    for(const path of ["src/server/checkout.server.ts","src/routes/api.orders.ts","src/routes/__root.tsx"]){
      expect(()=>prepareTanstackReviewedEdit({...base,fullyInspectedPaths:[...base.fullyInspectedPaths,path],drafts:[{path,content:"export const bad=1",create:true}]})).toThrow(expect.objectContaining({code:"BUILD_TANSTACK_SOURCE_UNSAFE"}));
    }
  });
});

it("canonicalizes only equivalent full-stack dependency drafts before exact candidate hashing",()=>{
  const pkg=JSON.parse(REGISTERED_FULLSTACK_MANIFEST);const starter=structuredClone(pkg);
  delete starter.dependencies["@prisma/adapter-pg"];delete starter.dependencies["@prisma/client"];delete starter.dependencies.pg;delete starter.devDependencies.prisma;delete starter.devDependencies["@types/pg"];
  const base=fixture({...files(),"package.json":JSON.stringify(starter)});
  const changed=JSON.stringify(Object.fromEntries(Object.entries(pkg).reverse()));
  const input={workspace:base,baseVersion:1,summary:"Build inventory",fullyInspectedPaths:["package.json"],sourceScope:"standalone-draft" as const};
  expect(prepareTanstackReviewedEdit({...input,drafts:[editable("package.json",changed)]}).edits[0]?.content).toBe(REGISTERED_FULLSTACK_MANIFEST);
  pkg.dependencies.lodash="4.17.21";const custom=JSON.stringify(pkg);
  expect(prepareTanstackReviewedEdit({...input,drafts:[editable("package.json",custom)]}).edits[0]?.content).toBe(custom);
});
