import { describe, it, expect } from "vitest";
import { runInNewContext } from "node:vm";
import {safeViteIframeFrame, PUBLIC_BASE_MARKER} from "./reactPreviewDevelopmentHmrIframeBridge";
import {injectNativeIframeHmrBootstrap, ZOEBUILD_IFRAME_HMR_SCRIPT} from "./reactPreviewDevelopmentNativeIframeHmr";

const grant="https://p-me-ca978112ca.preview.test/";
const privateBase="/api/build/projects/project_a/preview/preview_123e4567-e89b-42d3-a456-426614174000/content/"+"b".repeat(32)+"/";
describe("Phase 4E3C4B3 isolated iframe HMR transport",()=>{
  it("inserts bootstrap BEFORE Vite client imports without exposing any bearer",()=>{
    const original='<!doctype html><html><head><script type="module" src="'+grant+'@vite/client"></script></head><body>app</body></html>';
    const injected=injectNativeIframeHmrBootstrap(original);
    expect(injected.indexOf("__zoebuildHmrInstalled")).toBeLessThan(injected.indexOf("@vite/client"));
    expect(ZOEBUILD_IFRAME_HMR_SCRIPT).toContain('"vite-hmr"');
    expect(ZOEBUILD_IFRAME_HMR_SCRIPT).toContain('"application-hydrated"');
    expect(ZOEBUILD_IFRAME_HMR_SCRIPT).toContain('"application-interactive"');
    expect(ZOEBUILD_IFRAME_HMR_SCRIPT).toContain('event.isTrusted!==true');
    expect(ZOEBUILD_IFRAME_HMR_SCRIPT).not.toContain("RUNNER_SHARED_SECRET");
    expect(ZOEBUILD_IFRAME_HMR_SCRIPT).not.toContain("application-rpc");
  });
  it("preserves native HTTP and accepts delivery probes only from the exact editor",()=>{
    const editorOrigin="https://build.example.test";
    const messages:unknown[][]=[];
    const handlers:((event:unknown)=>void)[]=[];
    const parent={postMessage:(...args:unknown[])=>messages.push(args)};
    const nativeFetch=()=>Promise.resolve("native-http");
    class NativeXHR {}
    class NativeSocket {}
    const window={parent,location:{pathname:"/"},fetch:nativeFetch,
      XMLHttpRequest:NativeXHR,WebSocket:NativeSocket,
      addEventListener:(kind:string,handler:(event:unknown)=>void)=>{
        if(kind==="message")handlers.push(handler);
      }};
    const sandbox={window,fetch:nativeFetch,XMLHttpRequest:NativeXHR,EventTarget,
      crypto:{getRandomValues:(bytes:Uint8Array)=>bytes.fill(1)},
      setInterval:()=>0,clearInterval:()=>{}};
    const html=injectNativeIframeHmrBootstrap("<html><head></head></html>",editorOrigin,4);
    const script=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    runInNewContext(script!,sandbox);
    expect(window.fetch).toBe(nativeFetch);
    expect(sandbox.fetch).toBe(nativeFetch);
    expect(window.XMLHttpRequest).toBe(NativeXHR);
    expect(sandbox.XMLHttpRequest).toBe(NativeXHR);
    expect(window.WebSocket).not.toBe(NativeSocket);
    expect(messages[0]?.[1]).toBe(editorOrigin);
    messages.length=0;
    const data={kind:"zoebuild-preview-delivery-probe",nonce:"a".repeat(32)};
    const dispatch=(event:unknown)=>handlers.forEach(handler=>handler(event));
    dispatch({source:parent,origin:"https://wrong.example.test",data});
    dispatch({source:{},origin:editorOrigin,data});
    dispatch({source:parent,origin:editorOrigin,data:{...data,nonce:"invalid"}});
    expect(messages).toHaveLength(0);
    dispatch({source:parent,origin:editorOrigin,data});
    expect(messages).toEqual([[{kind:"zoebuild-preview-delivery-ack",nonce:data.nonce},editorOrigin]]);
  });
  it("fails closed without a safe head or with preexisting bootstrap",()=>{
    expect(()=>injectNativeIframeHmrBootstrap("<body>No head</body>")).toThrow();
    expect(()=>injectNativeIframeHmrBootstrap("<head>__zoebuildHmrInstalled</head>")).toThrow();
  });
  it("rewrites only the inert marker, not raw private Runner paths",()=>{
    const event=JSON.stringify({type:"update",updates:[{path:PUBLIC_BASE_MARKER+"src/index.tsx"}]});
    const message=safeViteIframeFrame(event,grant);
    expect(message).toContain("/src/index.tsx");
    expect(message).not.toContain(PUBLIC_BASE_MARKER);
    expect(safeViteIframeFrame(JSON.stringify({type:"update",path:privateBase+"app"}),grant)).toBeNull();
  });
  it("rejects wrong identities, non-Vite messages, oversized and malformed frames",()=>{
    for(const raw of ['bad',JSON.stringify({type:"unexpected"}),"x".repeat(70000)])
      expect(safeViteIframeFrame(raw,grant)).toBeNull();
    expect(safeViteIframeFrame('{"type":"connected"}',"https://private.internal/")).toBeNull();
  });
});
