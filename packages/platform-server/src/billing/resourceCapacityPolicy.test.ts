import {describe,it,expect} from "vitest";
import {evaluateResourceCapacity,evaluateResourceGrowth,projectResourceCapacity} from "./resourceCapacityPolicy";
const input={included:100n,purchased:0n,used:0n,reserved:0n};
describe("shared resource capacity policy",()=>{
  it.each([[0n,"normal"],[74n,"normal"],[75n,"approaching"],[89n,"approaching"],[90n,"almost_full"],[99n,"almost_full"],[100n,"reached"],[101n,"over_limit"]] as const)("classifies %s exactly",(used,state)=>{
    expect(evaluateResourceCapacity({...input,used}).state).toBe(state);
  });
  it("counts pending reservations and purchased extensions",()=>{
    const c=evaluateResourceCapacity({...input,purchased:50n,used:120n,reserved:20n});
    expect(c).toMatchObject({limit:150n,committed:140n,remaining:10n,state:"almost_full"});
  });
  it("allows exact fit but not excess growth",()=>{
    expect(evaluateResourceGrowth({...input,used:99n},1n).allowed).toBe(true);
    expect(evaluateResourceGrowth({...input,used:99n},2n)).toMatchObject({allowed:false,shortfall:1n});
  });
  it("does not block zero growth at or beyond the allowance",()=>{
    expect(evaluateResourceGrowth({...input,used:101n},0n).allowed).toBe(true);
    expect(evaluateResourceGrowth({...input,used:101n},1n).allowed).toBe(false);
  });
  it("does not treat zero allowance as unlimited",()=>{
    expect(evaluateResourceCapacity({...input,included:0n}).state).toBe("reached");
    expect(evaluateResourceGrowth({...input,included:0n},1n).allowed).toBe(false);
  });
  it("supports configurable warning thresholds",()=>{
    expect(evaluateResourceCapacity({...input,used:50n,warnings:{approachingBps:5000,almostFullBps:8000}}).state).toBe("approaching");
  });
  it("rejects invalid policies and quantities",()=>{
    expect(()=>evaluateResourceCapacity({...input,used:-1n})).toThrow();
    expect(()=>evaluateResourceGrowth(input,-1n)).toThrow();
    expect(()=>evaluateResourceCapacity({...input,warnings:{approachingBps:9000,almostFullBps:9000}})).toThrow();
  });
  it("transports values above the JS safe integer limit exactly",()=>{
    const n=9007199254740993n;
    expect(projectResourceCapacity({...input,included:n,used:n-1n})).toMatchObject({limit:n.toString(),remaining:"1",state:"almost_full"});
  });
});
