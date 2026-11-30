import { describe, expect, it, vi } from "vitest";
import { verifyDevelopmentPreviewDocument } from "./reactDevelopmentPreviewDocumentVerification";

const html = () => new Response(null,{status:200,headers:{"content-type":"text/html; charset=utf-8"}});
const failed = (status:number) => new Response(null,{status});
const url = "/preview-document-test";
function run(fetchImpl:typeof fetch,controller=new AbortController()) {
  return verifyDevelopmentPreviewDocument({url,signal:controller.signal,fetchImpl});
}
describe("bounded development document verification",()=>{
  it("requires exact 200 HTML and retains HEAD, no credentials and no cache",async()=>{
    const read=vi.fn<typeof fetch>().mockResolvedValue(html());
    expect(await run(read)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(url,expect.objectContaining({method:"HEAD",credentials:"omit",cache:"no-store"}));
  });
  it("recovers once from a transient gateway failure",async()=>{
    const read=vi.fn<typeof fetch>().mockResolvedValueOnce(failed(503)).mockResolvedValueOnce(html());
    expect(await run(read)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("recovers once from a transport rejection",async()=>{
    const read=vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(html());
    expect(await run(read)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("stops after two transient failures",async()=>{
    const read=vi.fn<typeof fetch>().mockResolvedValue(failed(503));
    expect(await run(read)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it.each([401,403,404,409,429,204,500])("does not replay terminal status %s",async status=>{
    const read=vi.fn<typeof fetch>().mockResolvedValue(failed(status));
    expect(await run(read)).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("does not accept a non-HTML response",async()=>{
    const read=vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:200,headers:{"content-type":"application/json"}}));
    expect(await run(read)).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("does not start a canceled probe",async()=>{
    const controller=new AbortController();controller.abort();
    const read=vi.fn<typeof fetch>().mockResolvedValue(html());
    expect(await run(read,controller)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it("discards a late success after cancellation",async()=>{
    const controller=new AbortController();
    const read=vi.fn<typeof fetch>().mockImplementation(async()=>{controller.abort();return html();});
    expect(await run(read,controller)).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
