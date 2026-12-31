import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {expectedDatabaseLogin} from "@zoeskoul/app-config/accounts";
import type {PrismaClient} from "@zoeskoul/db";

/** Verify the exact live platform identity, not a copied or application DB. */
export async function verifyBuilderLivePlatformDatabase(client:Pick<PrismaClient,"$queryRaw">,env:Readonly<Record<string,string|undefined>>=process.env):Promise<boolean>{
 const systemId=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID;
 if(!systemId||!/^[1-9][0-9]{0,19}$/.test(systemId))return false;
 const rows=await client.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='zoeskoul' AND current_schema()='public' AND inet_server_port()=5432 AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${systemId} FROM pg_control_system()) AND current_user::text=${expectedDatabaseLogin(env)} AND session_user=current_user AS ok`;
 return rows.length===1&&rows[0]?.ok===true;
}

/** The existing isolated local development database remains supported. */
export function builderPolicyPublicationConfigured(env:Readonly<Record<string,string|undefined>>=process.env):boolean{
 if(env.NODE_ENV==="production")return /^[1-9][0-9]{0,19}$/.test(env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID??"");
 if(env.NODE_ENV!=="development")return false;
 try{
  const url=new URL(env.DATABASE_URL??"");
  return ["postgres:","postgresql:"].includes(url.protocol)&&["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&url.port==="55432"&&url.pathname==="/learnoir_db"&&(url.searchParams.get("schema")??"public")==="public"&&!url.searchParams.has("options");
 }catch{return false;}
}
export async function verifyBuilderPolicyPublicationDatabase(client:Pick<PrismaClient,"$queryRaw">,env:Readonly<Record<string,string|undefined>>=process.env):Promise<boolean>{
 if(!builderPolicyPublicationConfigured(env))return false;
 if(env.NODE_ENV==="production")return verifyBuilderLivePlatformDatabase(client,env);
 const rows=await client.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
 const row=rows[0];
 return rows.length===1&&row?.db==="learnoir_db"&&row.schema==="public"&&["127.0.0.1","::1"].includes(row.addr)&&row.port===55432&&row.replica===false;
}
