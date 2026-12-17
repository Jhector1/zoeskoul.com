import "server-only";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {databaseBrowserConfiguration} from "./projectDatabaseBrowserConfiguration";
import {databaseSchemaBinding} from "./zoeDatabaseSchemaTool";
/** One observation policy for the agent and explicit data-only commands. The
 * private authority independently verifies this binding again on every call. */
export async function observeOwnedDevelopmentDatabaseBinding(client:PrismaClient,scope:Readonly<{ownerId:string;projectId:string;sourceVersion:number}>):Promise<string|null>{
 const configuration=databaseBrowserConfiguration();if(!configuration?.secret||!configuration.url||!configuration.caB64||scope.sourceVersion<1)return null;
 const {ownerId,projectId,sourceVersion}=scope;
 const current=await client.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,currentVersion:sourceVersion,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["environment"],equals:"development"}},select:{id:true,status:true,providerRef:true}}}});
 const resource=current?.resources[0];
 if(!resource||current?.resources.length!==1||resource.status!=="ready"||typeof resource.providerRef!=="string"||! /^[a-f0-9]{32}$/.test(resource.providerRef))return null;
 return databaseSchemaBinding(ownerId,projectId,sourceVersion,resource.id,resource.providerRef);
}

/** Detect a changed published selection between preparation and dispatch.
 * This is not a grant: the private authority independently verifies the full
 * committed grant, allocation and signed token before any production DML. */
export async function observeOwnedProductionDatabaseCommandBinding(client:PrismaClient,scope:Readonly<{ownerId:string;projectId:string;sourceVersion:number}>):Promise<string|null>{
 const configuration=databaseBrowserConfiguration();if(!configuration?.secret||!configuration.url||!configuration.caB64||scope.sourceVersion<1)return null;
 const {ownerId,projectId,sourceVersion}=scope;
 const p=await client.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,currentVersion:sourceVersion,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{hostedActivation:{select:{deploymentId:true,activationToken:true,generation:true}},resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["environment"],equals:"production"}},select:{id:true,status:true,providerRef:true}}}});
 const a=p?.hostedActivation,r=p?.resources[0];
 if(!a?.deploymentId||!a.activationToken||!r||p?.resources.length!==1||r.status!=="ready"||typeof r.providerRef!=="string"||! /^[a-f0-9]{32}$/.test(r.providerRef))return null;
 return createHash("sha256").update(JSON.stringify(["zoe-production-command-selection-v1",ownerId,projectId,sourceVersion,a.deploymentId,a.activationToken,String(a.generation),r.id,r.providerRef])).digest("hex");
}
