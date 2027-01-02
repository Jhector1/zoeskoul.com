import {it,expect,vi} from "vitest";
import {forwardApplicationMail} from "./applicationMail";
const lookup=vi.hoisted(()=>vi.fn());
vi.mock("@zoeskoul/platform-server/mail/directory",()=>({projectPeer:lookup}));
it("resolves the live project on every form request and fails closed after a transfer",async()=>{
  const peer={route:"a".repeat(32),origin:"http://zoemail-"+"a".repeat(32)+":3006",secret:"b".repeat(64),staging:false};
  lookup.mockResolvedValueOnce(peer).mockResolvedValue(null);
  const send=vi.fn(async()=>Response.json({received:true}));
  vi.stubEnv("ZOEMAIL_DIRECTORY_ENABLED","1");
  vi.stubGlobal("fetch",send);
  try{
    const input={action:"submit",projectId:"two",origin:"http://other"};
    expect(await (await forwardApplicationMail("one","alice",input)).json()).toEqual({received:true});
    expect(send).toHaveBeenCalledWith(peer.origin+"/api/application",expect.objectContaining({
      redirect:"error",body:JSON.stringify({projectId:"one",owner:"alice",input,privateApp:false})}));
    await expect(forwardApplicationMail("one","alice",input)).rejects.toThrow();
    expect(lookup).toHaveBeenCalledWith("GATEWAY","one");
    expect(send).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();}
});
