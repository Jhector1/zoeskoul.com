import {expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {compile} from "../src/studio";
import {hasMailUnsubscribeLink,mailDesignStarter,mailUnsubscribeToken} from "@zoeskoul/platform-server/mail/sdk";
it("compiles canonical MJML into a clickable opt-out and plain-text fallback",()=>{
  const doc=compile(mailDesignStarter);
  expect(hasMailUnsubscribeLink(doc.html,doc.text)).toBe(true);
  expect(doc.html).toContain('href="'+mailUnsubscribeToken+'"');
  expect(doc.text).toContain(mailUnsubscribeToken);
});
it("keeps legacy plain-text markers previewable but not campaign-ready",()=>{
  const doc=compile({...mailDesignStarter,source:mailDesignStarter.source.replace('<a href="'+mailUnsubscribeToken+'">Unsubscribe</a>',mailUnsubscribeToken)});
  expect(hasMailUnsubscribeLink(doc.html,doc.text)).toBe(false);
});
it.each(["{{email}}","https://example.org/{{unsubscribe}}","javascript:alert(1)"])("rejects unsupported link target %s",href=>{
  expect(()=>compile({...mailDesignStarter,source:mailDesignStarter.source.replace('href="'+mailUnsubscribeToken+'"','href="'+href+'"')})).toThrow();
});
