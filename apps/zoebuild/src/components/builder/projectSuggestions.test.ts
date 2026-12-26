import {expect,it} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {projectSuggestions,suggestionInventory} from "./projectSuggestions";

const project={title:"Hotel portfolio",description:null,stackId:"tanstack-start-v1",sourceVersion:3};
const inspect=(content:string)=>suggestionInventory({version:2,language:"web",activeFileId:"index.tsx",
  entryFileId:"index.tsx",openTabs:[],expanded:[],stdin:"",leftPct:30,
  nodes:["index.tsx","one.png","two.jpg","three.webp"].map(name=>({id:name,name,kind:"file" as const,
    content:name==="index.tsx"?content:"",parentId:null,createdAt:1,updatedAt:1}))} satisfies WorkspaceStateV2);
const input={project,commerce:false,inventory:inspect("<form/><nav/>"),history:[]};
it("uses reference filenames and metadata, with stable ranking and no echo of scoped private text",()=>{
  const ideas=projectSuggestions(input);
  expect(ideas[0]).toContain("gallery");
  expect(projectSuggestions(input)).toEqual(ideas);
  const chat={...input,history:[{role:"user" as const,text:"Improve form validation for private@example.com"}]};
  expect(projectSuggestions(chat)[0]).toContain("validation");
  expect(projectSuggestions(chat).join(" ")).not.toContain("private");
  expect(projectSuggestions({...chat,history:[{role:"assistant",text:"form validation"}]})).toEqual(ideas);
  expect(projectSuggestions({...chat,history:[{role:"user",text:ideas[0]!}]})).not.toContain(ideas[0]);
  expect(projectSuggestions({...input,project:{...project,title:"Mobile form"}})[0]).toContain("validation");
});
it("excludes existing features and disables suggestions for ineligible or empty projects",()=>{
  const inventory=inspect('<form aria-invalid/><nav/>Skip to content Gallery loading="lazy" FAQ <meta />');
  expect(projectSuggestions({...input,inventory})).toEqual([]);
  expect(projectSuggestions({...input,project:{...project,sourceVersion:0}})).toEqual([]);
  expect(projectSuggestions({...input,project:{...project,stackId:null}})).toEqual([]);
});
it("only proposes configured flows, and adapts to their implementation",()=>{
  const inventory=inspect("Login search");
  const neutral={...input,inventory,project:{...project,title:"Site"}};
  expect(projectSuggestions(neutral).join(" ")).not.toMatch(/cart|sign-in|search returns/);
  const configured={...neutral,features:{auth:true,database:true},commerce:true};
  expect(projectSuggestions(configured).join(" ")).toMatch(/cart link.*sign-in.*search returns/);
  expect(projectSuggestions({...configured,inventory:inspect("Login resetPassword cart search No results")}).join(" ")).not.toMatch(/cart link|sign-in|search returns/);
});
