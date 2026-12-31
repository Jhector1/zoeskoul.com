import {createProjectAgent} from "@zoeskoul/ai-core/buildAgent";
import * as ports from "./zoeProjectAgentPorts";

export * from "@zoeskoul/ai-core/buildAgent";
export const {runZoeProjectAgent,readZoeProjectAgentActivityAction}=createProjectAgent(ports);
