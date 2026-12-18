import {describe,expect,it} from "vitest";
import {PreviewCapacityWaitQueue} from "./previewCapacityWaitQueue.js";

describe("server-owned preview capacity waiting order",()=>{
  const eligible=()=>true;
  it("coalesces repeated projects and preserves their original order across requests",()=>{
    const q=new PreviewCapacityWaitQueue();
    expect(q.mayAdmit("a","one",false,eligible)).toBe(false);
    expect(q.mayAdmit("b","two",false,eligible)).toBe(false);
    expect(q.mayAdmit("a","one",false,eligible)).toBe(false);
    expect(q.mayAdmit("b","two",true,eligible)).toBe(false);
    expect(q.mayAdmit("c","three",true,eligible)).toBe(false);
    expect(q.mayAdmit("a","one",true,eligible)).toBe(true);
    q.forget("a","one");expect(q.mayAdmit("b","two",true,eligible)).toBe(true);
    q.forget("b","two");expect(q.mayAdmit("c","three",true,eligible)).toBe(true);
  });
  it("skips owners who cannot allocate another session without losing their place",()=>{
    const q=new PreviewCapacityWaitQueue();
    q.mayAdmit("a","one",false,eligible);q.mayAdmit("b","two",false,eligible);
    expect(q.mayAdmit("b","two",true,owner=>owner!=="a")).toBe(true);
    q.forget("b","two");expect(q.mayAdmit("a","one",true,eligible)).toBe(true);
  });
  it("expires abandoned requests and refreshes presence without changing priority",()=>{
    let clock=0;const q=new PreviewCapacityWaitQueue(4,2,75,()=>clock);
    q.mayAdmit("a","one",false,eligible);q.mayAdmit("b","two",false,eligible);
    clock=50;q.mayAdmit("b","two",false,eligible);
    clock=75;expect(q.mayAdmit("b","two",true,eligible)).toBe(true);
  });
  it("bounds owner and global entries, including duplicate retries",()=>{
    let clock=0;const q=new PreviewCapacityWaitQueue(2,1,75,()=>clock);
    q.mayAdmit("a","one",false,eligible);q.mayAdmit("a","one",false,eligible);
    expect(q.mayAdmit("a","two",true,eligible)).toBe(false);
    q.mayAdmit("b","one",false,eligible);expect(q.mayAdmit("c","one",true,eligible)).toBe(false);
    clock=76;expect(q.mayAdmit("c","one",true,eligible)).toBe(true);
  });
  it("does not conflate owner/project identifiers",()=>{
    const q=new PreviewCapacityWaitQueue();
    q.mayAdmit("a","b\u0000c",false,eligible);
    expect(q.mayAdmit("a\u0000b","c",true,eligible)).toBe(false);
    expect(q.mayAdmit("a","b\u0000c",true,eligible)).toBe(true);
  });
});
