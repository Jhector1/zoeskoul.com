import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
const read=(name:string)=>readFileSync(new URL(name,import.meta.url),"utf8");
it("uses the durable answer, exact grant, plan authority and shared private read before handoffs",()=>{
 const service=read("./zoeAssistantIntentService.ts"),start=service.indexOf("if(intent.databaseRecordQuery){"),end=service.indexOf("if(intent.databaseRecordProposal){",start),branch=service.slice(start,end);
 expect(start).toBeGreaterThan(service.indexOf("const intent = parseZoeSemanticIntent"));expect(end).toBeGreaterThan(start);
 for(const token of ["binding.grant.body.prompt.trim()!==prompt","checkActionAuthority(true)","observeOwnedDevelopmentDatabaseBinding(prisma","requestProjectDatabaseBrowser({ownerId:userId,projectId:buildProjectId,request,recordQueryBinding})","execution.appendAnswer(query.text)"])expect(branch).toContain(token);
 for(const token of ["commitDatabaseRecordCommand","return handoff(","finishReadOnlyAnswer("])expect(branch).not.toContain(token);
 expect(read("./projectDatabaseBrowserAuthority.ts")).toContain("browseProjectDatabase(session,names,request,bound.recordQueryBinding===undefined?editing:undefined)");
});

it("keeps live production values in the transient browser card",()=>{
 const service=read("./zoeAssistantIntentService.ts"),start=service.indexOf('if(requestedEnvironment==="production"){'),end=service.indexOf("const query=await runZoeDatabaseRecordQuery",start),branch=service.slice(start,end);
 expect(start).toBeGreaterThan(0);expect(end).toBeGreaterThan(start);expect(branch).toContain("execution.appendAnswer(makeZoeProductionQueryCard");expect(branch).not.toContain("requestProjectDatabaseBrowser");
 const card=read("../../app/[locale]/projects/[buildProjectId]/ZoeProductionDatabaseQueryCard.tsx");
 for(const token of ['environment:"production"','action:"rows"','cache:"no-store"','onClick={()=>void load()}','active.current?.abort()'])expect(card).toContain(token);
 for(const token of ["localStorage","sessionStorage","appendAnswer","editMode:","confirmed:"])expect(card).not.toContain(token);
});
