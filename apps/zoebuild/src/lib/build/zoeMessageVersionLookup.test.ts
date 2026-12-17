import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {historyFocusVersion,focusedHistoryQuery,focusedHistoryStatus} from "./historyRevisionActions";

const read=(name:string)=>readFileSync(new URL(`../../app/[locale]/projects/[buildProjectId]/${name}`,import.meta.url),"utf8");

describe("Message version lookup",()=>{
  it("uses the existing bounded beforeVersion cursor to include exactly the requested version",()=>{
    expect(historyFocusVersion(13,15)).toBe(13);
    expect(focusedHistoryQuery(13)).toBe("?beforeVersion=14");
    expect(focusedHistoryQuery(null)).toBe("");
    for(const version of [null,undefined,0,-1,1.5,NaN,16,999999999])
      expect(historyFocusVersion(version,15)).toBeNull();
  });
  it("never guesses a neighboring snapshot",()=>{
    expect(focusedHistoryStatus(13,[{version:12,restoreAvailable:true}],15,"tanstack-start-v1")).toBe("missing");
    expect(focusedHistoryStatus(13,[{version:13,restoreAvailable:true}],13,"tanstack-start-v1")).toBe("current");
  });
  it("honors server restore eligibility and unsupported stacks",()=>{
    const rows=[{version:13,restoreAvailable:true},{version:12,restoreAvailable:false}];
    expect(focusedHistoryStatus(13,rows,15,"tanstack-start-v1")).toBe("available");
    expect(focusedHistoryStatus(12,rows,15,"tanstack-start-v1")).toBe("read-only");
    expect(focusedHistoryStatus(12,rows,15,"react-vite-v1")).toBe("available");
    expect(focusedHistoryStatus(13,rows,15,"static-site-v1")).toBe("read-only");
  });
  it("opens the existing picker and never restores directly from chat",()=>{
    const shell=read("ProjectBuilderShell.tsx"),actions=read("ZoeChatMessageActions.tsx"),history=read("ProjectRevisionHistory.tsx");
    expect(shell).toContain("setHistoryFocusVersion(message.savedVersion!==undefined&&message.savedVersion>0?message.savedVersion:null)");
    expect(shell).toContain("focusVersion={historyFocusVersion}");
    expect(actions).toContain("Find saved version V${visibleSavedVersion}");
    expect(actions).not.toContain("fetch(");
    expect(history).toContain('requestAction("switch",focusVersion)');
    expect(history).toContain("payload.currentVersion !== props.currentVersion");
    expect(history).toContain("if (!pageReady || loading || busy");
    expect(history).toContain("pageKeyRef.current !== pageKey");
    expect(history).toContain('if (kind === "switch") void restoreVersion(version)');
  });
});
