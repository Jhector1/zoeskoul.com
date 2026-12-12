import "server-only";
import type {Prisma} from "@zoeskoul/db";
import {readConnectorHandoff} from "./connectorAuthorizationContract";
export type ConnectorExecutionScope=Readonly<{buildProjectId:string;ownerId:string;executionId?:string;sourceVersion?:number}>;
export async function readWaitingConnector(client:Pick<Prisma.TransactionClient,"buildRun">,scope:ConnectorExecutionScope,connectorId:string){
 const rows=await client.buildRun.findMany({where:{buildProjectId:scope.buildProjectId,...(scope.executionId?{id:scope.executionId}:{}),operation:"ai_edit",status:"running",errorCode:null,AND:[{meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{meta:{path:["userId"],equals:scope.ownerId}},{meta:{path:["continuationRequested"],equals:true}},...(scope.sourceVersion===undefined?[]:[{meta:{path:["sourceVersion"],equals:scope.sourceVersion}}])]},select:{id:true,meta:true},take:2});
 if(rows.length!==1)return null;
 const m=rows[0]!.meta;if(!m||typeof m!=="object"||Array.isArray(m)||!("continuationGrant" in m)||typeof m.sourceVersion!=="number")return null;
 if(!Object.prototype.hasOwnProperty.call(m,"connectorHandoff"))return null;
 const handoff=readConnectorHandoff(m);if(!handoff)throw Error("CONNECTOR_HANDOFF_INVALID");
 const requirement=handoff.requirements.find(r=>r.connectorId===connectorId);return requirement?{id:rows[0]!.id,sourceVersion:m.sourceVersion,requirement}:null;
}
