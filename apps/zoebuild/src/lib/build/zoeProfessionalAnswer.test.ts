import {intentExamples} from "./projectPrompts.fixture";
import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {encodeZoeAnswerEvents,readZoeAnswerEventStream} from "./zoeAnswerEventStream";
import {parseZoeChatSubmission} from "./zoeChatHistoryContract";
import {parseZoeSemanticIntent} from "./zoeSemanticIntent";
const source=(p:string)=>readFileSync(new URL(p,import.meta.url),"utf8");
const id="10372f53-65e6-4ba8-883d-2f5748d72210";

describe("E17L.5 professional answer architecture",()=>{
  it("routes informational messages without stuffing long answers into a classifier",()=>{
    expect(parseZoeSemanticIntent({action:"answer",pagePath:"none",provider:"",reply:"",conversationMode:"discuss"}).action).toBe("answer");
    expect(parseZoeSemanticIntent({action:"answer",pagePath:"none",provider:"",reply:"A long speculative answer",conversationMode:"discuss"}).reply).toBe("");
    const intent=source("./zoeAssistantIntentService.ts");
    expect(source("../../../../zoeai/src/conversation.ts")).toContain("intentPrompt({...input.facts,...policyText}");
    expect(intentExamples).toContain('For action=answer return reply as an empty string');
    const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(intent).toContain('intent.action==="answer"');
    expect(intent).toContain('readZoeAnswerEventStream(answerResponse)');
    expect(intent).toContain('let reply=text;');
    expect(intent).toContain('await execution!.appendAnswer(reply)');
    expect(shell).not.toContain("/assistant/answer");
  });
  it("handles a professional length answer and unicode without truncation",async()=>{
    const long='```java\n'+'System.out.println("Hello 🌍");\n'.repeat(500)+'```';
    const stream=encodeZoeAnswerEvents(long);
    const text=await readZoeAnswerEventStream(new Response(stream,{headers:{"Content-Type":"text/event-stream"}}));
    expect(text).toBe(long);
    expect(parseZoeChatSubmission({clientTurnId:id,role:"assistant",text})?.text).toBe(long);
  });
  it("rejects truncated streams instead of storing incomplete answers",async()=>{
    const response=new Response('event: delta\ndata: {"text":"part"}\n\n',{headers:{"Content-Type":"text/event-stream"}});
    await expect(readZoeAnswerEventStream(response)).rejects.toThrow(/before completion/);
  });
  it("requires canonical owner and entitlement gates on the second operation",()=>{
    const route=source("./zoeAssistantAnswerService.ts");
    for(const fragment of ["getBuildProjectCommand(","enforceSameOriginPost(req)","await executionFence()",
      "createZoeConversationTransport(aiProjectScope(req,", "ZOE_CHAT_MESSAGE_MAX_UTF8_BYTES"])
      expect(route).toContain(fragment);
    expect(route).not.toContain("directProviderCall");
    expect(route).not.toContain("createRequiredZoeBuildAssistantTransport");
    expect(route).not.toContain("admitV1FreeTextOperation");
    const metering=source("./serverOwnedZoeBuildMetering.ts");
    expect(metering).toContain('purpose: "intent" | "edit" | "answer"');
  });
});
