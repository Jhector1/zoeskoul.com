import {describe,expect,it,vi} from "vitest";
import {chmodSync,linkSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readCustomHostnameCredentialFile,cloudflareCustomHostnameConfig,createCloudflareCustomHostnameProvider} from "./cloudflareCustomHostnameProvider";

const id="0d89c70d-ad9f-4843-b99f-6cc0252067e9",host="www.customer.example";
const config={zoneId:"b".repeat(32),apiToken:"domain_token_abcdefghijklmnopqrstuvwxyz",allowWrites:true,cnameTarget:"connect.zoebuild.site"};
const result={id,hostname:host,status:"pending",ownership_verification:{type:"txt",name:"_cf-custom-hostname.www.customer.example",value:"owner-token"},ssl:{status:"pending_validation",validation_records:[{txt_name:"_acme-challenge.www.customer.example",txt_value:"cert-token"}]}};
const response=(value:unknown,status=200)=>new Response(JSON.stringify(status===200?{success:true,result:value}:{success:false,errors:[]}),{status,headers:{"content-type":"application/json"}});

describe("Cloudflare custom hostname provider",()=>{
  it("requires an explicitly reviewed activation and one scoped credential",()=>{
    const env={ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"1",ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW:"cloudflare-saas-2026-12-14",CLOUDFLARE_ZONE_ID:"b".repeat(32),ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET:"connect.zoebuild.site",CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN:config.apiToken};
    expect(cloudflareCustomHostnameConfig(env,true)).toEqual(config);
    expect(cloudflareCustomHostnameConfig(env)).toEqual({...config,allowWrites:false});
    expect(()=>cloudflareCustomHostnameConfig({...env,CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN:""},true)).toThrow("CUSTOM_DOMAIN_API_TOKEN_UNAVAILABLE");
    expect(()=>cloudflareCustomHostnameConfig({...env,CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN:config.apiToken},true)).toThrow("CUSTOM_DOMAIN_LEGACY_ENV_CONFLICT");
    expect(()=>cloudflareCustomHostnameConfig({...env,ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW:"old"},true)).toThrow("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  });
  it("reads only a private exact-schema credential file and rejects unsafe files",()=>{
    const dir=mkdtempSync(join(tmpdir(),"zb-domain-")),path=join(dir,"secret.json"),{zoneId,apiToken}=config;
    const value={zoneId,apiToken};
    try{
      writeFileSync(path,JSON.stringify(value),{mode:0o600});expect(readCustomHostnameCredentialFile(path)).toEqual(value);
      chmodSync(path,0o644);expect(()=>readCustomHostnameCredentialFile(path)).toThrow("CUSTOM_DOMAIN_SECRET_FILE_INVALID");chmodSync(path,0o600);
      symlinkSync(path,join(dir,"link"));expect(()=>readCustomHostnameCredentialFile(join(dir,"link"))).toThrow("CUSTOM_DOMAIN_SECRET_FILE_INVALID");
      linkSync(path,join(dir,"hard"));expect(()=>readCustomHostnameCredentialFile(path)).toThrow("CUSTOM_DOMAIN_SECRET_FILE_INVALID");rmSync(join(dir,"hard"));
      for(const bad of [{...value,apiToken:"short"},{...value,readToken:apiToken,writeToken:apiToken},{...value,zoneId:"invalid"},{...value,extra:1}]){writeFileSync(path,JSON.stringify(bad));expect(()=>readCustomHostnameCredentialFile(path)).toThrow("CUSTOM_DOMAIN_SECRET_FILE_INVALID");}
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
  it("uses the same scoped token for exact lookup and authorized mutations",async()=>{
    const fetchImpl=vi.fn(async(url:string|URL|Request,init?:RequestInit)=>response(String(url).includes("?")?[result]:result));
    const provider=createCloudflareCustomHostnameProvider(config,fetchImpl as typeof fetch);
    expect(await provider.find(host)).toMatchObject({id,hostname:host,status:"pending",sslStatus:"pending_validation"});
    expect(await provider.create(host)).toMatchObject({validationMethod:"http",ownership:{type:"TXT",value:"owner-token"},certificateValidation:[{type:"TXT",value:"cert-token"}]});
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({Authorization:`Bearer ${config.apiToken}`});
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({Authorization:`Bearer ${config.apiToken}`});
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toEqual({hostname:host,ssl:{method:"http",type:"dv",settings:{min_tls_version:"1.2"}}});
    expect(String(fetchImpl.mock.calls[1]?.[1]?.body)).not.toContain(config.apiToken);
    await provider.remove(id);
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({method:"DELETE",headers:{Authorization:`Bearer ${config.apiToken}`}});
    const readOnly=createCloudflareCustomHostnameProvider({...config,allowWrites:false},fetchImpl as typeof fetch);
    await expect(readOnly.create(host)).rejects.toThrow("CUSTOM_DOMAIN_PROVIDER_INPUT_INVALID");
    await expect(readOnly.remove(id)).rejects.toThrow("CUSTOM_DOMAIN_PROVIDER_INPUT_INVALID");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
  it("preserves reported legacy TXT and unknown validation methods without mutating the hostname",async()=>{
    for(const method of ["txt","http","email",undefined,"unknown"]){
      const fetchImpl=vi.fn(async(_url:string|URL|Request,_init?:RequestInit)=>response({...result,ssl:{...result.ssl,method}}));
      const provider=createCloudflareCustomHostnameProvider(config,fetchImpl as typeof fetch);
      const value=await provider.read(id,host);
      expect(value.validationMethod).toBe(method==="txt"||method==="http"||method==="email"?method:null);
      expect(value.certificateValidation).toEqual([{type:"TXT",name:"_acme-challenge.www.customer.example",value:"cert-token"}]);
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({method:"GET"});
    }
  });
  it("preserves an active CNAME certificate validation record",async()=>{
    const provider=createCloudflareCustomHostnameProvider(config,vi.fn(async()=>response({...result,ssl:{status:"active",validation_records:[{status:"active",cname_name:"_acme-challenge.www.customer.example",cname_target:"verify.example.net"}]}})) as typeof fetch);
    expect((await provider.read(id,host)).certificateValidation).toEqual([{type:"CNAME",name:"_acme-challenge.www.customer.example",value:"verify.example.net"}]);
  });
  it("fails closed on duplicate, foreign or malformed provider records",async()=>{
    const duplicate=createCloudflareCustomHostnameProvider(config,vi.fn(async()=>response([result,result])) as typeof fetch);
    await expect(duplicate.find(host)).rejects.toThrow("CUSTOM_DOMAIN_PROVIDER_DUPLICATE");
    const foreign=createCloudflareCustomHostnameProvider(config,vi.fn(async()=>response({...result,hostname:"other.example"})) as typeof fetch);
    await expect(foreign.read(id,host)).rejects.toThrow("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  });
});
