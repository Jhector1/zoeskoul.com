import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
/** Local acceptance safety guard only. Never import from production routes. */
export async function requireLocalMediaOptimizationDatabase(ownerId:string){
    const enabled=()=>process.platform==="darwin" && ["development","test"].includes(process.env.NODE_ENV??"") && process.env.ZOEBUILD_MEDIA_OPTIMIZATION_PILOT==="1" && !!ownerId && process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID===ownerId;
    if(!enabled())throw Error("MEDIA_OPTIMIZATION_PILOT_DISABLED");
    const url=new URL(process.env.DATABASE_URL??"");
    if(!["postgres:","postgresql:"].includes(url.protocol)||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public")throw Error("MEDIA_OPTIMIZATION_DB_REFUSED");
    const rows=await prisma.$queryRaw<Array<{db:string;addr:string;port:number;schema:string;recovery:boolean}>>`SELECT current_database() AS db, host(inet_server_addr()) AS addr, inet_server_port() AS port,current_schema() AS schema, pg_is_in_recovery() AS recovery`;
    const db=rows[0];if(rows.length!==1||!db||db.db!=="learnoir_db"||!["127.0.0.1","::1"].includes(db.addr)||db.port!==55432||db.schema!=="public"||db.recovery!==false)throw Error("MEDIA_OPTIMIZATION_DB_REFUSED");
}
