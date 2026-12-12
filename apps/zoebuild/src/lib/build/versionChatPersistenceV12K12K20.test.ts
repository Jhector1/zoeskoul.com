import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const source=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
const route=source("../../app/api/build/projects/[buildProjectId]/assistant/history/route.ts");
const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
const history=source("../../app/[locale]/projects/[buildProjectId]/ProjectRevisionHistory.tsx");
describe("K20 conversation isolation and migration policy",()=>{
  it("authorizes the project and binds GET/POST to authoritative selected source",()=>{
    expect(route).toContain("getBuildProjectCommand(");
    expect(route).not.toContain("savedVersion:{lte:scope.sourceVersion}");
    expect(route).toContain("where: {buildProjectId,savedVersion:scope.savedVersion}");
    expect(route).toContain("where:{buildProjectId,version:{lte:atOrBelow}}");
    expect(route).toContain("readZoeChatAncestors(selected,atOrBelow=>");
    expect(route).toContain("ancestry(tx,buildProjectId,scope.savedVersion)");
    expect(route).toContain("timelineRows(tx,buildProjectId,ancestors,remaining)");
    expect(route).toContain("zoeChatScopeBatches(scopes)");
    expect(route).toContain("tx.zoeBuildChatLineage.findMany");
    expect(route).not.toContain("tx.codeProjectRevision.findMany");
    expect(route).toContain("if (!matchingZoeVersionScope(expected,scope))");
    expect(route).toContain("if (!matchingZoeVersionScope(scope,expected))");
    expect(route).toContain("currentScope(tx,auth.codeProjectId,auth.userId)");
    expect(route).toContain("BUILD_CHAT_VERSION_STALE");
    expect(route).toContain("savedVersion:scope.savedVersion");
    expect(route).toContain("TransactionIsolationLevel.Serializable");
  });
  it("invalidates old context while retaining the mounted transcript and rejecting late results",()=>{
    expect(shell).toContain("chatHistoryRef.current = [];");
    const activation = shell.slice(shell.indexOf("function activateChatScope"),shell.indexOf("async function resolveChatScope"));
    // Clear abandoned branches, but retain the transcript for ordinary forward saves.
    const branchGuard = `if (prior && (scope.savedVersion < prior.savedVersion ||
        (scope.savedVersion !== prior.savedVersion && scope.savedVersion !== scope.sourceVersion))) {`;
    const guardedClear = activation.slice(activation.indexOf(branchGuard), activation.indexOf("// The separate user-instruction cache"));
    expect(activation).toContain(branchGuard);
    expect(guardedClear).toContain("setMessages([]);");
    expect(activation.replace(guardedClear, "")).not.toContain("setMessages([])");
    expect(activation).toContain("setChatSnapshotReady(false)");
    expect(shell).toContain("chatScopeEpochRef.current !== epoch || !matchingZoeVersionScope(chatScopeRef.current,scope)");
    expect(shell).toContain("reconcileZoeChatTimelinePage(previous,{rows:timeline,hasOlder})");
    expect(shell).toContain("setChatHasOlder(page.hasOlder)");
    expect(shell).not.toContain("setMessages(display.slice(-120))");
    expect(shell).toContain("matchingZoeVersionScope(chatScopeRef.current,scope)");
    expect(shell).toContain("await historyWritesRef.current;");
    expect(history).toContain("await props.onBeforeSwitch?.()");
  });
  it("keeps messages keyed to immutable client turn ID and paginates without deletion",()=>{
    expect(route).toContain("skipDuplicates:true");
    expect(route).toContain("BUILD_CHAT_ID_CONFLICT");
    expect(route).toContain('requested.get("before")');
    expect(route).not.toContain("zoeBuildChatMessage.deleteMany");
  });
});
