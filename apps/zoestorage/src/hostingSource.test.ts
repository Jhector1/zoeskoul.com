import {once} from "node:events"
import {createHash} from "node:crypto"
import type {AddressInfo} from "node:net"
import type {Pool} from "pg"
import {it,expect,vi} from "vitest"
import {buildMediaObjectKey} from "@zoeskoul/build-contracts"
import {headers,objectRoutes} from "@zoeskoul/storage-client/protocol"
import {streamRevision} from "@zoeskoul/storage-client/client"
import {objectAuthority} from "./objectAuthority"
import {gateway} from "./http"
it("restricts the source peer to retained revisions and verifies authority again before EOF",async()=>{
 const keys={build:"a".repeat(64),ai:"b".repeat(64),source:"c".repeat(64)}
 const data=Buffer.from("saved bytes"),scope={ownerId:"owner",buildProjectId:"site"}
 const sha=createHash("sha256").update(data).digest("hex")
 const key=buildMediaObjectKey(scope,"asset_"+"a".repeat(32),sha)
 let reads=0
 const db={async query(sql:string,params?:unknown[]){
   if(sql.startsWith("INSERT INTO"))return {rowCount:1}
   if(sql.startsWith('SELECT DISTINCT "byteLength" FROM "ZoeStorageRetained"')&&
      JSON.stringify(params)===JSON.stringify(["owner","site",key,sha])&&++reads<4)
     return {rowCount:1,rows:[{byteLength:data.length}]}
   return {rowCount:0,rows:[]}
 }} as unknown as Pool
 const service=objectAuthority(db,{chunks:{async *readChunks(){yield data}}} as unknown as Parameters<typeof objectAuthority>[1])
 const http=gateway(db,keys,{async verify(){throw Error()},async image(){throw Error()}},undefined,undefined,undefined,undefined,service)
 http.server.listen(0,"127.0.0.1");await once(http.server,"listening")
 try{
  const url="http://127.0.0.1:"+(http.server.address() as AddressInfo).port
  vi.stubEnv("ZOESTORAGE_INTERNAL_URL",url);vi.stubEnv("ZOESTORAGE_SOURCE_SECRET",keys.source)
  const read=async()=>{const bytes=[];for await(const v of streamRevision(key,undefined,"source"))bytes.push(v);return Buffer.concat(bytes)}
  expect(await read()).toEqual(data)
  await expect(read()).rejects.toThrow()
  expect((await fetch(url+objectRoutes.stat,{method:"POST",headers:headers("source",keys.source,"{}",objectRoutes.stat),body:"{}"})).status).toBe(403)
 }finally{http.server.close();vi.unstubAllEnvs()}
})
