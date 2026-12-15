import {describe,expect,it,vi} from "vitest";
import {cloudflareCustomHostnameConfig,createCloudflareCustomHostnameProvider} from "./cloudflareCustomHostnameProvider";

const id="a".repeat(32),host="www.customer.example";
const config={zoneId:"b".repeat(32),readToken:"read_token_abcdefghijklmnopqrstuvwxyz",writeToken:"write_token_abcdefghijklmnopqrstuvwxyz",cnameTarget:"connect.zoebuild.site"};
const result={id,hostname:host,status:"pending",ownership_verification:{type:"txt",name:"_cf-custom-hostname.www.customer.example",value:"owner-token"},ssl:{status:"pending_validation",validation_records:[{txt_name:"_acme-challenge.www.customer.example",txt_value:"cert-token"}]}};
const response=(value:unknown,status=200)=>new Response(JSON.stringify(status===200?{success:true,result:value}:{success:false,errors:[]}),{status,headers:{"content-type":"application/json"}});

describe("Cloudflare custom hostname provider",()=>{
  it("requires an explicitly reviewed activation and separate scoped credentials",()=>{
    const env={ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"1",ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW:"cloudflare-saas-2026-12-14",CLOUDFLARE_ZONE_ID:"b".repeat(32),ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET:"connect.zoebuild.site",CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN:config.readToken,CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN:config.writeToken};
    expect(cloudflareCustomHostnameConfig(env,true)).toEqual(config);
    expect(()=>cloudflareCustomHostnameConfig({...env,CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN:config.readToken},true)).toThrow("CUSTOM_DOMAIN_TOKEN_SCOPE_NOT_SEPARATED");
    expect(()=>cloudflareCustomHostnameConfig({...env,ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW:"old"},true)).toThrow("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  });
  it("uses read credentials for exact lookup and write credentials only for mutations",async()=>{
    const fetchImpl=vi.fn(async(url:string|URL|Request,init?:RequestInit)=>response(String(url).includes("?")?[result]:result));
    const provider=createCloudflareCustomHostnameProvider(config,fetchImpl as typeof fetch);
    expect(await provider.find(host)).toMatchObject({id,hostname:host,status:"pending",sslStatus:"pending_validation"});
    expect(await provider.create(host)).toMatchObject({ownership:{type:"TXT",value:"owner-token"},certificateValidation:[{type:"TXT",value:"cert-token"}]});
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({Authorization:`Bearer ${config.readToken}`});
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({Authorization:`Bearer ${config.writeToken}`});
    expect(String(fetchImpl.mock.calls[1]?.[1]?.body)).not.toContain(config.writeToken);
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
