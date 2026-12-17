import "server-only";
import {createHash} from "node:crypto";
import {parseExpectedMigrationHistory} from "./standaloneVerificationMigrationJournal";
/** Exact immutable migration bytes, never a model/browser-supplied history. */
export function expectedStandaloneDevelopmentHistory(files:readonly Readonly<{path:string;content:string}>[]){
 const paths=new Set<string>();
 for(const f of files){if(paths.has(f.path))throw Error("APP_DATABASE_DEVELOPMENT_SCHEMA_DENIED");paths.add(f.path);}
 if(!paths.has("prisma.config.ts")||![...paths].some(p=>/^prisma\/.+\.prisma$/.test(p)))throw Error("APP_DATABASE_DEVELOPMENT_SCHEMA_DENIED");
 const history=parseExpectedMigrationHistory(files.filter(f=>f.path.startsWith("prisma/migrations/")&&f.path.endsWith("/migration.sql")).map(f=>({name:/^prisma\/migrations\/([A-Za-z0-9_-]{1,255})\/migration\.sql$/.exec(f.path)?.[1],checksum:createHash("sha256").update(f.content,"utf8").digest("hex")})));
 if(!history)throw Error("APP_DATABASE_DEVELOPMENT_SCHEMA_DENIED");
 return history;
}
