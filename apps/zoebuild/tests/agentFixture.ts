import {createProjectAgent} from "@zoeskoul/ai-core/buildAgent";
import * as analysis from "../src/lib/build/zoeProjectAgentPorts";
export * from "../src/lib/build/zoeProjectAgentLoop";
export const {runZoeProjectAgent}=createProjectAgent(analysis);
