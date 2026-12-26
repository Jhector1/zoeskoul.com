import {afterEach,expect,it,vi} from "vitest";
import {subscribeEditorThumbnail} from "./editorMediaThumbnailRequest";
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it("shares thumbnail reads through bounded retry, detaches hidden listeners and stops on denial",async()=>{
  vi.useFakeTimers();vi.stubGlobal("window",globalThis);
  const fetch=vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(new Response("webp",{headers:{"content-length":"4","content-type":"image/webp"}}))
    .mockResolvedValue(new Response(null,{status:403}));
  vi.stubGlobal("fetch",fetch);
  const a=vi.fn(),b=vi.fn();
  const hide=subscribeEditorThumbnail("one",a);
  const stop=subscribeEditorThumbnail("one",b);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(1);hide();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(2);expect(a).not.toHaveBeenCalled();expect(b).toHaveBeenCalledOnce();
  stop();
  const denied=subscribeEditorThumbnail("two",a);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(3);expect(a).not.toHaveBeenCalled();denied();
});
