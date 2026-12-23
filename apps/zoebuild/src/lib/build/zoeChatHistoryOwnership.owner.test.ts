import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
const read=(s:string)=>readFileSync(new URL(s,import.meta.url),"utf8");
const api=read("../../app/api/build/projects/[buildProjectId]/assistant/history/route.ts");
const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
const css=read("../../app/[locale]/projects/[buildProjectId]/ZoeAssistantMessage.module.css");
describe("E17L auth, durable restore and scoped code styling",()=>{
  it("checks project authorization on both GET and POST before accessing messages",()=>{
    expect(api).toContain("getBuildProjectCommand(");
    expect(api).toContain("createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true})");
    const auth=api.slice(api.indexOf("async function ownedProject("),api.indexOf("// GET and POST"));
    expect(auth).toContain("const access = await loadCurrentBuildAccessSnapshot(req)");
    expect(auth).toContain('if (!access.userId) return { kind: "unauthorized" as const }');
    expect(auth).toContain("access, buildProjectId, reader: createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true})");
    expect(auth).toContain('if (!project || project.status === "archived")');
    expect(api).toContain("where:{id:projectId,ownerId,archivedAt:null}");
    const get=api.slice(api.indexOf("export async function GET("),api.indexOf("export async function POST("));
    const post=api.slice(api.indexOf("export async function POST("));
    for(const handler of [get,post]) {
      const authorization=handler.indexOf("await ownedProject(req, buildProjectId)");
      const transaction=handler.indexOf("await prisma.$transaction(");
      const scopedOwner=handler.indexOf("await currentScope(tx,auth.codeProjectId,auth.userId)");
      const accessMessages=handler.indexOf("tx.zoeBuildChatMessage.");
      expect(authorization).toBeGreaterThanOrEqual(0);
      expect(transaction).toBeGreaterThan(authorization);
      expect(scopedOwner).toBeGreaterThan(transaction);
      expect(accessMessages).toBeGreaterThan(scopedOwner);
      expect(handler.slice(authorization,transaction)).toContain('auth.kind === "unauthorized"');
      expect(handler.slice(authorization,transaction)).toContain('auth.kind === "missing"');
      expect(handler.slice(scopedOwner,accessMessages)).toContain("matchingZoeVersionScope(");
    }
    expect(api).toContain("enforceSameOriginPost(req)");
    expect(api).toContain("BUILD_CHAT_ID_CONFLICT");
    expect(api).toContain("KEEP_MESSAGES = 120");
  });
  it("waits for project history before paying for a new AI request and orders writes",()=>{
    expect(shell).toContain("await ensureChatHistoryLoaded()");
    expect(shell).toContain("historyWritesRef.current = historyWritesRef.current.catch");
    expect(shell).toContain("serializeZoeConversationHistory(chatHistoryRef.current)");
    expect(shell).toContain("role=\"status\" className=\"zb-project-assistant-plan-error\"");
  });
  it("keeps code layout and copy controls inside the chat only",()=>{
    for (const fragment of [".markdown :global(.zoe-code-frame)",".markdown :global(.zoe-code-toolbar)",
      ".markdown :global(.zoe-code-copy svg)",".markdown :global(.zoe-code-frame pre)","overflow-x: auto"])
      expect(css).toContain(fragment);
  });
});
