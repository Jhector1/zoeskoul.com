import {expect} from "vitest";
export const disposable=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE";
export async function isolatedBillingClient(){
 if(!disposable)throw Error("DISPOSABLE_DATABASE_ONLY");
 const url=new URL(process.env.DATABASE_URL??"");
 const database=process.env.RESOURCE_PG_DATABASE??"";
 const isolated=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE";
 const port=isolated?(process.env.RESOURCE_PG_TEST_PORT??""):"55432";
 const nonce=process.env.RESOURCE_PG_TEST_NONCE??"";
 if(isolated&&(!/^5543[3-9]$/.test(port)||!/^[a-f0-9]{32}$/.test(nonce)))throw Error("BUILDER_ACCEPTANCE_REFUSED_GUARD");
 if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!==port||!/^zoe_billing_accept_[a-f0-9]{24}$/.test(database)||url.pathname!==`/${database}`||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("BUILDER_ACCEPTANCE_REFUSED_URL");
 const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
 try{const [row]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
 expect(row).toMatchObject({db:database,schema:"public",port:Number(port),replica:false});expect(["127.0.0.1","::1"]).toContain(row.addr);
 if(isolated){const guard=await db.$queryRaw<Array<{nonce:string}>>`SELECT "nonce" FROM "__ai4b4e2e_guard" LIMIT 2`;if(guard.length!==1||guard[0]?.nonce!==nonce)throw Error("BUILDER_ACCEPTANCE_REFUSED_MARKER");}
 return db;}catch(e){await db.$disconnect();throw e;}
}
