import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("standalone initial media and chat-only workspace",()=>{
  it("uses the same metered media dispatch and settles the initial conversation without a source handoff",()=>{
    const intent=source("./zoeAssistantIntentService.ts");
    expect(intent).toContain("const mediaScope=initialLaunch?null:standaloneMediaScope");
    expect(intent).toContain("recoverDurableMediaIntent(req,standaloneMediaScope,checkMediaExecution)");
    expect(intent).toContain("dispatchDurableMediaIntent(req,standaloneMediaScope,intent,checkMediaExecution)");
    expect(intent).toContain("if(initialLaunch&&receipt.ok)initialConversationCompleted=true");
    expect(intent).not.toContain("Standalone media generation in a new project is not available");
  });
  it("only mounts the application pane after source or a persisted application handoff",()=>{
    const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(shell).toContain("const showApplicationPanel=previewSourceVersion>0||applicationRequested||savedTasks.length>0");
    expect(shell).toContain('if(payload.applicationRequested===true)setApplicationRequested(true)');
    expect(shell).toContain('data-zoe-layout={!showApplicationPanel?"chat"');
    expect(shell).toContain("{showApplicationPanel ? <>");
    expect(shell).toContain("previewSourceVersion>0&&(props.project.stackId");
    const authority=source("./initialBuildGenerationAuthority.ts");
    expect(authority).toContain('...(handedOff?{applicationRequested:true as const}:{})');
    expect(source("./zoeConversationTransport.ts")).toContain("converse(input,signal)");
    expect(source("../../../../zoeai/src/conversation.ts")).toContain("conversationRoute()");
  });
});
