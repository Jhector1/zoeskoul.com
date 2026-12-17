import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {createConnectorAuthorizationRegistry,type ConnectorAuthorizationAdapter} from "./connectorAuthorizationContract";
import type {ConnectorExecutionScope} from "./connectorAuthorizationWaiting";
import {shopifyConnectorAuthorization} from "../commerce/shopifyConnectorAuthorization";
export type RegisteredConnector=ConnectorAuthorizationAdapter<PrismaClient,ConnectorExecutionScope>&Readonly<{planning:Readonly<{connectorId:string;capabilities:readonly string[];base:string;resourceHint:string}>;status:(request:Request,projectId:string)=>Promise<Response>;begin:(request:Request,projectId:string)=>Promise<Response>;select:(request:Request,projectId:string,installationId:string)=>Promise<Response>}>;
const adapters:readonly RegisteredConnector[]=[shopifyConnectorAuthorization];
export const connectorAuthorizationRegistry=createConnectorAuthorizationRegistry<PrismaClient,ConnectorExecutionScope,RegisteredConnector>(adapters);
export const connectorAuthorizationEvidence=()=>adapters.map(a=>a.planning);
