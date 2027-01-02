import {it,expect} from "vitest";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {loadPosition,savePosition} from "../src/archiveCursor";
it("resumes an archive pass across one-shot workers without accepting foreign or malformed hints",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"mail-cursor-"));
  try{
    expect(await loadPosition(dir,"alpha")).toEqual({});
    const row={message:{boxId:"mailbox",id:"four"},delivery:{deliveryId:"last",attempt:3},inquiry:"next"};
    await savePosition(dir,"alpha",row);
    await writeFile(dir+"/cursor.json.new","interrupted");
    expect(await loadPosition(dir,"alpha")).toEqual(row);
    expect(await loadPosition(dir,"beta")).toEqual({});
    await writeFile(dir+"/cursor.json",'{"owner":"alpha","cursor":{"submission":{"gt":"unsafe"}}}');
    expect((await loadPosition(dir,"alpha")).submission).toBeUndefined();
    await writeFile(dir+"/cursor.json","truncated");
    expect(await loadPosition(dir,"alpha")).toEqual({});
  }finally{await rm(dir,{recursive:true,force:true});}
});
