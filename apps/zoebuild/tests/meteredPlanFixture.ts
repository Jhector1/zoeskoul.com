import {createBuildAiPlannerFromJsonTransport} from "@zoeskoul/build-ai";
import {meterPlanAttempt} from "../src/lib/build/meteredZoeBuildPlanning";
export function createMeteredZoeBuildAttemptPlanner(input:Parameters<typeof meterPlanAttempt>[0]){
  return createBuildAiPlannerFromJsonTransport(meterPlanAttempt(input));
}
