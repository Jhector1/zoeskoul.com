import {requiredPreviewCookieBoundaries} from "./reactPreviewPublicSuffix";
import {describe,expect,it} from "vitest";
import {assertNativePreviewIngressHeaders,isNativePreviewPrivateAuthority,nativePreviewApplicationOrigin,nativePreviewProjectFromHost,
  nativePreviewProjectLabel,resolveNativePreviewEditorConfig,resolveNativePreviewOriginConfig,tryResolveNativePreviewOriginConfig} from "./reactPreviewApplicationOrigin";

const env={ZOEBUILD_EDITOR_ORIGIN:"https://build.example.com",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://preview-example.net"};
describe("native application origin policy",()=>{
  it("maps a project to one stable reversible isolated host",()=>{
    const config=resolveNativePreviewOriginConfig(env);
    const origin=nativePreviewApplicationOrigin("cmwvhcusk0002u0dlwhxh9uh2",config);
    expect(origin).toBe(`https://${nativePreviewProjectLabel("cmwvhcusk0002u0dlwhxh9uh2")}.preview-example.net`);
    expect(nativePreviewProjectFromHost(new URL(origin).hostname,config)).toBe("cmwvhcusk0002u0dlwhxh9uh2");
    expect(nativePreviewProjectFromHost(new URL(origin).hostname.replace(/.$/,"x"),config)).toBeNull();
  });
  it("rejects overlapping domains, ports, malformed hosts and spoofed forwarding",()=>{
    expect(()=>resolveNativePreviewOriginConfig({...env,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://apps.example.com"})).toThrow();
    expect(()=>resolveNativePreviewOriginConfig({...env,ZOEBUILD_EDITOR_ORIGIN:"https://build.example.com:443"})).toThrow();
    const config=resolveNativePreviewOriginConfig(env);
    expect(()=>assertNativePreviewIngressHeaders({host:"build.example.com",forwardedHost:"evil.example",forwardedProto:"https"},config)).toThrow();
    expect(()=>assertNativePreviewIngressHeaders({host:"build.example.com:443",forwardedHost:null,forwardedProto:null},config)).toThrow();
  });
  it("classifies only the exact editor and canonical project hosts",()=>{
    const config=resolveNativePreviewOriginConfig(env);
    expect(assertNativePreviewIngressHeaders({host:"build.example.com",forwardedHost:"build.example.com",forwardedProto:"https"},config)).toEqual({kind:"editor"});
    const host=new URL(nativePreviewApplicationOrigin("project_1",config)).hostname;
    expect(assertNativePreviewIngressHeaders({host,forwardedHost:host,forwardedProto:"https"},config)).toEqual({kind:"preview",buildProjectId:"project_1"});
    expect(()=>assertNativePreviewIngressHeaders({host:`unknown.${config.previewDomain}`,forwardedHost:null,forwardedProto:"https"},config)).toThrow();
  });
});

it("allows only the exact private Runner callback, never a preview host or general internal routes",()=>{
  const config=resolveNativePreviewOriginConfig(env), internal={ZOEBUILD_INTERNAL_AUTHORITY_HOST:"172.31.254.1:3004"};
  const request={host:"172.31.254.1:3004",forwardedHost:null,forwardedProto:null,pathname:"/api/internal/build/preview-source-authority",method:"POST"};
  expect(isNativePreviewPrivateAuthority(request,config,internal)).toBe(true);
  expect(isNativePreviewPrivateAuthority({...request,forwardedHost:request.host,forwardedProto:"http"},config,internal)).toBe(true);
  for(const change of [{method:"GET"},{pathname:"/"},{pathname:request.pathname+"/extra"},{forwardedHost:"other.example.net"},{forwardedProto:"https"},{host:"other.example.net"}])
    expect(isNativePreviewPrivateAuthority({...request,...change},config,internal)).toBe(false);
  expect(isNativePreviewPrivateAuthority(request,config,{})).toBe(false);
  const preview=new URL(nativePreviewApplicationOrigin("project_1",config)).hostname;
  expect(isNativePreviewPrivateAuthority({...request,host:preview},config,{ZOEBUILD_INTERNAL_AUTHORITY_HOST:preview})).toBe(false);
});

 it("uses a dedicated loopback suffix only for native local development",()=>{
 const local={NODE_ENV:"development",ZOEBUILD_EDITOR_ORIGIN:"https://zoebuild-editor.localhost",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://localhost"};
 const config=resolveNativePreviewOriginConfig(local);
 const host=new URL(nativePreviewApplicationOrigin("project_1",config)).hostname;
 expect(host.endsWith(".localhost")).toBe(true);
 expect(nativePreviewProjectFromHost(host,config)).toBe("project_1");
 expect(()=>resolveNativePreviewOriginConfig({...local,NODE_ENV:"production"})).toThrow();
 expect(()=>resolveNativePreviewOriginConfig({...local,ZOEBUILD_EDITOR_ORIGIN:"https://other.localhost"})).toThrow();
 expect(()=>resolveNativePreviewOriginConfig({...local,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://preview.localhost"})).toThrow();
 });

it("refuses an ordinary shared cookie suffix in production",()=>{
 const prod={NODE_ENV:"production",ZOEBUILD_EDITOR_ORIGIN:"https://build.example.com",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://preview-example.net"};
 expect(()=>resolveNativePreviewOriginConfig(prod)).toThrow("NATIVE_PREVIEW_PUBLIC_SUFFIX_BOUNDARY_REQUIRED");
 // github.io is an example PSL rule, NOT a proposed ZoeBuild hostname.
 expect(resolveNativePreviewOriginConfig({...prod,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://github.io"}).previewDomain).toBe("github.io");
 expect(()=>resolveNativePreviewOriginConfig({...prod,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://github.io",ZOEBUILD_EDITOR_ORIGIN:"https://editor.github.io"})).toThrow();
});

it("keeps the editor and private authority configurable while preview admission is absent",()=>{
 const production={NODE_ENV:"production",ZOEBUILD_EDITOR_ORIGIN:"https://build.zoeskoul.com"};
 const editor=resolveNativePreviewEditorConfig(production);
 expect(editor.editorOrigin).toBe("https://build.zoeskoul.com");
 expect(tryResolveNativePreviewOriginConfig(production)).toBeNull();
 const request={host:"10.203.1.1:33004",forwardedHost:null,forwardedProto:null,
  pathname:"/api/internal/build/preview-source-authority",method:"POST"};
 expect(isNativePreviewPrivateAuthority(request,editor,{...production,ZOEBUILD_INTERNAL_AUTHORITY_HOST:request.host})).toBe(true);
});

it("requires both the nested preview suffix and its registrable parent boundary",()=>{
 expect(requiredPreviewCookieBoundaries("preview.zoebuild.site")).toEqual(["preview.zoebuild.site","zoebuild.site"]);
 expect(requiredPreviewCookieBoundaries("zoebuild.dev")).toEqual(["zoebuild.dev"]);
 expect(requiredPreviewCookieBoundaries("p.preview.example.co.uk")).toEqual(["p.preview.example.co.uk","preview.example.co.uk","example.co.uk"]);
 expect(requiredPreviewCookieBoundaries("site")).toEqual([]);
 expect(()=>resolveNativePreviewOriginConfig({NODE_ENV:"production",ZOEBUILD_EDITOR_ORIGIN:"https://build.zoeskoul.com",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://preview.zoebuild.site"})).toThrow("NATIVE_PREVIEW_PUBLIC_SUFFIX_BOUNDARY_REQUIRED");
});

it("rejects retired Fly configuration without disabling editor authority",()=>{
 const prod={NODE_ENV:"production",ZOEBUILD_EDITOR_ORIGIN:"https://build.zoeskoul.com"};
 for(const provider of ["fly","managed-domain","cloudflare-pages"]){
  for(const origin of ["https://fly.dev","https://old-project.fly.dev"]){
   expect(tryResolveNativePreviewOriginConfig({...prod,ZOEBUILD_PREVIEW_ORIGIN_PROVIDER:provider,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:origin})).toBeNull();
  }
 }
 expect(tryResolveNativePreviewOriginConfig({...prod,ZOEBUILD_PREVIEW_ORIGIN_PROVIDER:"fly",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://pages.dev"})).toBeNull();
 expect(resolveNativePreviewEditorConfig(prod).editorOrigin).toBe(prod.ZOEBUILD_EDITOR_ORIGIN);
 expect(resolveNativePreviewOriginConfig({...prod,ZOEBUILD_PREVIEW_ORIGIN_PROVIDER:"cloudflare-pages",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://pages.dev"}).provider).toBe("cloudflare-pages");
});
