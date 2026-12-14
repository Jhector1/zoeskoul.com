import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
const edit=read("../../lib/build/zoeAssistantEditService.ts"),intent=read("../../lib/build/zoeAssistantIntentService.ts");
const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx"),message=read("../../app/[locale]/projects/[buildProjectId]/ZoeAssistantMessage.tsx");
const composer=read("./ZoeBuildPromptComposer.tsx"),links=read("./ZoeBillingActionLinks.tsx");
describe("credit shortage chat presentation",()=>{
  it("uses typed funding rejection and existing durable reply persistence",()=>{
    expect(edit).toContain("const creditShortageMessage = () => aiCreditShortageMessage(checkpointFiles)");
    expect(edit).toContain('if (isAiCreditShortage(error)) return await terminalResult({ok:false,code:"INSUFFICIENT_CREDITS",message:creditShortageMessage()},402)');
    expect(edit).toContain('send("failure",await withStoredReply(failure,failure.message))');
    expect(intent).toContain('if (isAiCreditShortage(error)) return result(requestId,{ok:false,code:"INSUFFICIENT_CREDITS",message:aiCreditShortageMessage()},402)');
    expect(intent).toContain("const storedReply=await execution.appendReply(message)");
  });
  it("renders the same navigation in durable history, composer and retained-task notices",()=>{
    expect(message).toContain("<ZoeBillingActionLinks action={billingAction}/>");
    expect(composer).toContain("<ZoeBillingActionLinks action={zoeCreditShortageBillingAction(billingLocale)}");
    expect(shell).toContain("<ZoeBillingActionLinks action={savedTaskBillingAction}/>");
    expect(shell).toContain("response?.status===402&&isAiCreditShortageCode(payload?.code)");
    expect(links).toContain('rel="noopener noreferrer"');
    expect(links).not.toMatch(/fetch\(|onClick=|window\.location|resumeSavedGeneration/);
  });
});
