import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";

const source=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");

describe("GEN13B.4 private zero-version presentation boundaries",()=>{
  it("keeps project cards, chat badges, history and publishing on positive saved versions",()=>{
    const cards=source("../../components/builder/ProjectCards.tsx");
    const messages=source("../../app/[locale]/projects/[buildProjectId]/ZoeChatMessageActions.tsx");
    const history=source("../../app/[locale]/projects/[buildProjectId]/ProjectRevisionHistory.tsx");
    const publish=source("../../components/builder/PublishProjectButton.tsx");
    expect(cards).toContain("const hasSavedVersion=project.sourceVersion>0");
    expect(messages).toContain("savedVersion>0");
    expect(history).toContain("revision.version>0");
    expect(publish).toContain("const blocked=initialRevisionPending||(unsavedSource&&!recovering)||publishing||managing||checking||inProgress||(publishBlocked&&!recovering)");
    expect(publish).toContain("disabled={blocked}");
    // Recovery can bypass the pending-publication block, never the first saved revision guard.
    expect(publish).toContain('onClick={()=>{if(blocked)return;if(recovering)void manage("recover",null);else void publish();}}');
  });
  it("uses lifecycle copy and an explicit pre-save preview placeholder",()=>{
    const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(shell).toContain("initialApplicationPresentation");
    expect(shell).toContain("Preview starts after the first verified version is saved.");
    expect(shell).toContain("previewSourceVersion>0&&!pendingFileEdit");
  });
});

it("hydrates the actual empty source history and gives failed reads a bounded retryable state",()=>{
  const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
  const history=source("../../app/api/build/projects/[buildProjectId]/source-history/route.ts");
  expect(history).toContain("currentVersion:0,activeVersion:null,hasMore:false,revisions:[]");
  expect(shell).toContain("decodeZoeSourceHistoryChatScope(body,expectedSourceVersion)");
  expect(shell).toContain('else throw new Error("Conversation scope unavailable")');
  expect(shell).toContain("!disposed && currentChatProjectRef.current===projectId");
  expect(shell).toContain("Retry conversation");
  expect(shell).toContain("Conversation unavailable");
  expect(shell.match(/signal:AbortSignal.timeout\(20_000\)/g)?.length).toBeGreaterThanOrEqual(2);
});
