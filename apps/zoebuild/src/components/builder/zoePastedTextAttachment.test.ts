import {describe,expect,it} from "vitest";
import {prepareZoePastedText,ZOE_LONG_PASTE_CHARS,ZOE_PASTED_TEXT_INSTRUCTION} from "./zoePastedTextAttachment";
import {BOUNDED_ORIGINAL_BYTES} from "@/lib/build/originalMultipartPolicy";
import {projectUploadKind} from "./projectMediaClient";
describe("long pasted text",()=>{
 it("keeps text through the threshold inline",()=>{
  expect(prepareZoePastedText("x".repeat(ZOE_LONG_PASTE_CHARS),0)).toEqual({kind:"inline"});
 });
 it("retains exact Unicode, whitespace and line breaks in a real supported file",async()=>{
  const text="é漢字 😀\n  ".repeat(700),r=prepareZoePastedText(text,1,new Date("2026-12-17T11:00:00.000Z"));
  expect(r.kind).toBe("attachment");if(r.kind!=="attachment")throw Error("missing file");
  expect(r.file.name).toBe("Pasted text 2026-12-17T11-00-00-000Z.txt");
  expect(r.file.type).toBe("text/plain");expect(await r.file.text()).toBe(text);expect(projectUploadKind(r.file)).toBe("file");
 });
 it("refuses a full attachment tray, NUL and oversized UTF-8 without truncation",()=>{
  expect(prepareZoePastedText("x".repeat(4001),0).kind).toBe("blocked");
  expect(prepareZoePastedText("x".repeat(4001)+"\0",1).kind).toBe("blocked");
  expect(prepareZoePastedText("é".repeat(BOUNDED_ORIGINAL_BYTES/2+1),1).kind).toBe("blocked");
  expect(ZOE_PASTED_TEXT_INSTRUCTION).toContain("as my message");
 });
});
