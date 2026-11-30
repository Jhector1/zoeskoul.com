import { describe, expect, it } from "vitest";
import { classifyTanstackPreviewTransition, isTanstackLiveBinaryPath } from "./tanstackLivePreviewTransition";
import type { ProductionBuildJobRequestV1 } from "./index";

const bytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
const file = (path:string, checksum:string) => ({path,encoding:"base64" as const,data:bytes,
  mimeType:"image/png" as const,sizeBytes:68,checksum});
const digest1 = `sha256:${"a".repeat(64)}`;
const digest2 = `sha256:${"b".repeat(64)}`;
const old:ProductionBuildJobRequestV1 = {protocolVersion:1,operation:"production-build",buildProjectId:"p",
  sourceVersion:1,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
  files:[{path:"src/routes/index.tsx",content:"hi"}],
  binaryFiles:[file("public/images/logo.png",digest1)]};
const next = (binaryFiles:ProductionBuildJobRequestV1["binaryFiles"],version=2):ProductionBuildJobRequestV1 =>
  ({...old,sourceVersion:version,binaryFiles});
const classify = (candidate:ProductionBuildJobRequestV1, mode:"development"|"immutable"="development") =>
  classifyTanstackPreviewTransition({mode,previous:old,next:candidate,allowBinaryLive:true});

describe("saved public image live-preview transition",()=>{
  it("admits verified public PNG replacement without changing the preview lease",()=>{
    expect(classify(next([file("public/images/logo.png",digest2)]))).toMatchObject({
      action:"live_candidate",changedPaths:["public/images/logo.png"]});
  });
  it("admits image rename/move as deletion plus addition",()=>{
    expect(classify(next([file("public/assets/renamed.png",digest1)]))).toMatchObject({
      action:"live_candidate",changedPaths:["public/assets/renamed.png","public/images/logo.png"]});
  });
  it("keeps binary opt-in disabled by default",()=>{
    expect(classifyTanstackPreviewTransition({mode:"development",previous:old,
      next:next([file("public/images/renamed.png",digest1)])})).toMatchObject({action:"restart"});
  });
  it("admits root image rename, upload, delete, replacement and root/public moves",()=>{
    const original = file("Screenshot 2026-11-22 at 1.37.32\u202fAM.png",digest1);
    const previous = {...old,binaryFiles:[original]};
    const renamed = {...original,path:"red2.png"};
    const assess = (binaryFiles:ProductionBuildJobRequestV1["binaryFiles"],allowBinaryLive=true) =>
      classifyTanstackPreviewTransition({mode:"development",previous,
        next:{...previous,sourceVersion:2,binaryFiles},allowBinaryLive});
    expect(assess([renamed])).toMatchObject({action:"live_candidate",
      changedPaths:[original.path,"red2.png"]});
    for (const candidate of [[],[original,renamed],[{...original,checksum:digest2}],
      [{...original,path:"public/images/"+original.path}],
      [renamed,{...renamed,path:"extra.png"}]])
      expect(assess(candidate).action).toBe("live_candidate");
    expect(classify(next([renamed])).action).toBe("live_candidate");
    expect(assess([renamed],false).action).toBe("restart");
    for (const candidate of [[{...renamed,path:"red2.jpg"}],
      [{...renamed,path:".hidden.png"}],[{...renamed,path:"src/red2.png"}]])
      expect(assess(candidate).action).toBe("restart");
    // A case-only alias is structurally rejected, not eligible for restart.
    expect(assess([{...renamed,path:original.path.toLowerCase()}]))
      .toMatchObject({action:"reject",reason:"invalid_files"});
    expect(classifyTanstackPreviewTransition({mode:"immutable",previous,
      next:{...previous,sourceVersion:2,binaryFiles:[renamed]},allowBinaryLive:true}).action).toBe("restart");
  });
  it("admits batched public image moves/deletes but rejects cross-snapshot binary/text collisions",()=>{
    const second = file("public/images/second.png",digest1);
    const previous = {...old,binaryFiles:[...old.binaryFiles!,second]};
    const candidate = {...previous,sourceVersion:2,binaryFiles:[{...second,path:"public/assets/second.png"}]};
    expect(classifyTanstackPreviewTransition({mode:"development",previous,next:candidate,allowBinaryLive:true}).action).toBe("live_candidate");
    const converted = {...candidate,files:[...candidate.files,{path:second.path,content:"text"}]};
    // Both directions are rejected: a text path in one revision must not
    // alias a binary path in the other revision.
    expect(classifyTanstackPreviewTransition({mode:"development",previous,
      next:converted,allowBinaryLive:true})).toMatchObject({action:"reject",reason:"invalid_files"});
    expect(classifyTanstackPreviewTransition({mode:"development",previous:converted,
      next:{...previous,sourceVersion:3},allowBinaryLive:true})).toMatchObject({action:"reject",reason:"invalid_files"});
  });
  it("requires restart for private/non-public binary, immutable lease and protected text",()=>{
    expect(classify(next([file("src/assets/logo.png",digest2)]))).toMatchObject({action:"restart"});
    expect(classify(next([file("public/images/logo.png",digest2)]),"immutable")).toMatchObject({action:"restart"});
    expect(classify({...next([file("public/images/logo.png",digest2)]),files:[
      ...old.files,{path:"package.json",content:'{"new":true}'}]})).toMatchObject({action:"restart"});
  });
  it("rejects non-image and hidden/public traversal destinations",()=>{
    for(const name of ["public/.env", "public/images/.private.png", "public/images/../logo.png",
      "src/assets/logo.png","public/images/x.svg","public/images/x.png/extra"])
      expect(isTanstackLiveBinaryPath(name)).toBe(false);
    expect(isTanstackLiveBinaryPath("public/images/logo.png")).toBe(true);
    expect(isTanstackLiveBinaryPath("public/logo.webp")).toBe(true);
  });
});

describe("binary field-order stability across transports",()=>{
  it("does not mark identical media as changed solely due to record property order",()=>{
    const prior=old.binaryFiles![0]!;
    const reordered={path:prior.path,mimeType:prior.mimeType,sizeBytes:prior.sizeBytes,checksum:prior.checksum,encoding:prior.encoding,data:prior.data};
    const edited={...next([reordered]),files:[{path:"src/routes/index.tsx",content:"updated"}]};
    expect(classify(edited)).toMatchObject({action:"live_candidate",changedPaths:["src/routes/index.tsx"]});
    const changed={...edited,binaryFiles:[{...reordered,data:"different"}]};
    expect(classify(changed).changedPaths).toContain(prior.path);
  });
});
