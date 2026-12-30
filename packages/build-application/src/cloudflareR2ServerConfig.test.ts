import { describe,it } from "vitest";
import assert from "node:assert/strict";
import { chmodSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPrivateR2Configuration } from "./cloudflareR2ServerConfig";
const config = {accountId:"a".repeat(32),bucket:"zoemail-r2-test",accessKeyId:"b".repeat(32),secretAccessKey:"c".repeat(64)};
function fixture(run:(dir:string)=>void){
  const home=mkdtempSync(join(tmpdir(),"private-r2-")), old=process.env.HOME;
  try {
    process.env.HOME=home;
    const dir=join(home,".zoeskoul","secrets");mkdirSync(dir,{recursive:true,mode:0o700});
    run(dir);
  } finally {
    if(old===undefined)delete process.env.HOME;else process.env.HOME=old;
    rmSync(home,{recursive:true,force:true});
  }
}
describe("shared private R2 configuration",()=>{
  it("selects distinct explicit product files without a fallback",()=>fixture(dir=>{
    writeFileSync(join(dir,"zoebuild-media-r2.json"),JSON.stringify({...config,bucket:"ide-r2"}),{mode:0o600});
    assert.throws(()=>readPrivateR2Configuration("mail"));
    writeFileSync(join(dir,"zoemail-r2.json"),JSON.stringify(config),{mode:0o600});
    assert.deepEqual(readPrivateR2Configuration("mail"),config);
    assert.equal(readPrivateR2Configuration("builder-media").bucket,"ide-r2");
    assert.throws(()=>readPrivateR2Configuration("builder-publish"));
  }));
  it("rejects symlinks and group-readable credentials",()=>fixture(dir=>{
    const target=join(dir,"real.json"), file=join(dir,"zoemail-r2.json");
    writeFileSync(target,JSON.stringify(config),{mode:0o600});symlinkSync(target,file);
    assert.throws(()=>readPrivateR2Configuration("mail"));
    rmSync(file);writeFileSync(file,JSON.stringify(config),{mode:0o600});chmodSync(file,0o640);
    assert.throws(()=>readPrivateR2Configuration("mail"),/UNSAFE/);
  }));
  it("rejects oversized, malformed and unexpected fields",()=>fixture(dir=>{
    const file=join(dir,"zoemail-r2.json");
    for(const raw of ["x".repeat(4097),"{",JSON.stringify({...config,extra:true}),JSON.stringify({...config,accountId:123})]){
      writeFileSync(file,raw,{mode:0o600});assert.throws(()=>readPrivateR2Configuration("mail"));
    }
  }));
});
