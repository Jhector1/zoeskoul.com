import {describe,expect,it} from "vitest";
import {parseOwnerPreviewCommand,parseOwnerPreviewUsage,parseRunnerOwnerPreviewUsage,previewSessionCanStop,previewSessionLabel} from "./previewOwnerSessions";
const previewId="preview_11111111-1111-4111-8111-111111111111";
const row={buildProjectId:"project-a",previewId,state:"ready",title:"My project"};
const usage={ok:true,limit:2,pendingStarts:0,otherSessions:0,unavailableSessions:0,sessions:[row]};
describe("preview owner controls",()=>{
  it("accepts exact commands but rejects owner overrides and unknown fields",()=>{
    expect(parseOwnerPreviewCommand({action:"list"})).toEqual({action:"list"});
    expect(parseOwnerPreviewCommand({action:"stop",buildProjectId:"project-a",previewId})).toEqual({action:"stop",buildProjectId:"project-a",previewId});
    expect(parseOwnerPreviewCommand({action:"resume",buildProjectId:"project-a"})).toEqual({action:"resume",buildProjectId:"project-a"});
    expect(parseOwnerPreviewCommand({action:"list",ownerId:"foreign"})).toBeNull();
    expect(parseOwnerPreviewCommand({action:"stop",buildProjectId:"project-a",previewId:"bad"})).toBeNull();
    expect(parseOwnerPreviewCommand({action:"resume",buildProjectId:"../private"})).toBeNull();
  });
  it("projects only safe runner metadata and validates counts and states",()=>{
    expect(parseRunnerOwnerPreviewUsage({...usage,sessions:[{...row,containerId:"internal",basePath:"private"}]}).sessions)
      .toEqual([{buildProjectId:"project-a",previewId,state:"ready"}]);
    expect(parseOwnerPreviewUsage(usage).sessions).toEqual([row]);
    expect(parseRunnerOwnerPreviewUsage({...usage,limit:3}).limit).toBe(3);
    expect(parseOwnerPreviewUsage({...usage,limit:4}).limit).toBe(4);
    for(const limit of [0,-1,2.5,"3",NaN,Infinity])expect(()=>parseRunnerOwnerPreviewUsage({...usage,limit})).toThrow();
    expect(()=>parseRunnerOwnerPreviewUsage({...usage,sessions:[{...row,state:"secret"}]})).toThrow();
    expect(()=>parseOwnerPreviewUsage({...usage,unavailableSessions:-1})).toThrow();
  });
  it("keeps in-flight transitions non-stoppable and identifies cleanup",()=>{
    expect(previewSessionCanStop("starting")).toBe(false);
    expect(previewSessionCanStop("closing")).toBe(false);
    expect(previewSessionCanStop("ready")).toBe(true);
    expect(previewSessionCanStop("recovering")).toBe(true);
    expect(previewSessionLabel("closing")).toBe("Stopping…");
  });
});
