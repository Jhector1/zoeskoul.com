import {describe,expect,it} from "vitest";
import {recordZoeDraftTransition,retainZoeDraftTransitions,ZOE_DRAFT_TRANSITION} from "./zoeAgentEditConvergence";
type Observation={action:string;arguments:Record<string,unknown>;response:unknown};
const a="a".repeat(64),b="b".repeat(64),c="c".repeat(64);
describe("ordinary edit convergence",()=>{
  it("counts repeated no-op edits across slices, independent of model commentary and intervening reads",()=>{
    const observations:Observation[]=[];
    expect(recordZoeDraftTransition(observations,1,a,b)).toBe(false);
    expect(recordZoeDraftTransition(observations,2,b,b)).toBe(false);
    observations.push({action:"read",arguments:{},response:{}});
    const restored=structuredClone(observations);
    expect(recordZoeDraftTransition(restored,4,b,b)).toBe(false);
    expect(recordZoeDraftTransition(restored,6,b,b)).toBe(true);
    expect(observations.filter(o=>o.action===ZOE_DRAFT_TRANSITION)).toHaveLength(2);
  });
  it("pauses exact recurring source cycles but permits new source",()=>{
    const observations:Observation[]=[];
    expect(recordZoeDraftTransition(observations,1,a,b)).toBe(false);
    expect(recordZoeDraftTransition(observations,2,b,a)).toBe(false);
    expect(recordZoeDraftTransition(observations,3,a,b)).toBe(false);
    expect(recordZoeDraftTransition(observations,4,b,a)).toBe(false);
    expect(recordZoeDraftTransition(observations,5,a,b)).toBe(true);
    expect(recordZoeDraftTransition(observations,6,b,c)).toBe(false);
  });
  it("bounds retained evidence, ignores duplicate ordinals, and preserves unrelated tool results",()=>{
    const observations:Observation[]=[{action:"media_generate",arguments:{},response:{}}];
    for(let n=1;n<=20;n++)recordZoeDraftTransition(observations,n,a,n.toString(16).padStart(64,"0"));
    expect(recordZoeDraftTransition(observations,20,a,b)).toBe(false);
    retainZoeDraftTransitions(observations);
    expect(observations.filter(o=>o.action===ZOE_DRAFT_TRANSITION)).toHaveLength(12);
    expect(observations.at(-1)?.action).toBe("media_generate");
  });
});
