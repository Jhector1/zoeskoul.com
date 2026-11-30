import { describe, expect, it } from "vitest";
import { classifyTanstackPreviewTransition, isTanstackLiveSourcePath,
  type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";

const request = (sourceVersion:number, files:Record<string,string>) => ({
  operation:"production-build",stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
  buildProjectId:"project",sourceVersion,files:Object.entries(files).map(([path,content])=>({path,content})),
}) as unknown as ProductionBuildJobRequestV1;
const before={"src/layouts/SiteLayout.tsx":"before","src/styles.css":"before"};
const after={"src/layouts/SiteLayout.tsx":"after","src/styles.css":"after","src/routes/contact.tsx":"new page"};
describe("shared layout and presentation data development transitions",()=>{
  it("admits the exact page/navigation/CSS path combination for development",()=>{
    expect(classifyTanstackPreviewTransition({mode:"development",previous:request(26,before),next:request(27,after)}))
      .toEqual({action:"live_candidate",reason:"eligible_source_change",changedPaths:["src/layouts/SiteLayout.tsx","src/routes/contact.tsx","src/styles.css"]});
  });
  it("allows bounded layout and presentation data paths only",()=>{
    for(const path of ["src/layouts/SiteLayout.tsx","src/layouts/shared/Main.jsx","src/layouts/Layout.css","src/data/site.ts","src/data/content.json"])
      expect(isTanstackLiveSourcePath(path),path).toBe(true);
    for(const path of ["src/layouts/server/Private.tsx","src/layouts/auth.tsx","src/data/config.ts","src/data/.env","src/data/generated/site.ts","src/data/__generated__/site.ts","src/data/a/../site.ts","src/data/site.tsx","src/layouts/main.ts","src/layouts/config.json","src/router.tsx","src/routeTree.gen.ts","vite.config.ts","src/server/Private.ts"])
      expect(isTanstackLiveSourcePath(path),path).toBe(false);
  });
  it("keeps immutable, dirty, stale and protected transitions closed",()=>{
    const previous=request(26,before),next=request(27,after);
    expect(classifyTanstackPreviewTransition({mode:"immutable",previous,next}).action).toBe("restart");
    expect(classifyTanstackPreviewTransition({mode:"development",previous,next,hasUnsavedChanges:true}).action).toBe("hold");
    expect(classifyTanstackPreviewTransition({mode:"development",previous,next:request(26,after)}).action).toBe("reject");
    expect(classifyTanstackPreviewTransition({mode:"development",previous,next:request(27,{...after,"src/data/config.ts":"private"})}).reason).toBe("protected_files_changed");
    expect(classifyTanstackPreviewTransition({mode:"development",previous,next:request(27,{...after,"package.json":"changed"})}).reason).toBe("dependencies_changed");
  });
});
