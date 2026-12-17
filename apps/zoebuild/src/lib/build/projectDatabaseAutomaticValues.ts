// The browser bypasses Prisma's client-side defaults. These deliberately
// narrow editor conventions are based on the live, locked PostgreSQL catalog,
// not an assumption that every similarly named field is application-managed.
// Never generate foreign keys, business identifiers, nullable fields or custom
// defaults; database constraints and native defaults remain authoritative.
export type DatabaseAutomaticValue="uuid"|"timestamp";
export function isAuditTimestamp(name:unknown,type:unknown):boolean{
 return (type===1114||type===1184)&&(name==="createdAt"||name==="created_at"||isUpdatedTimestamp(name));
}
export function isUpdatedTimestamp(name:unknown):boolean{return name==="updatedAt"||name==="updated_at";}
export function automaticInsertValue(row:Record<string,unknown>):DatabaseAutomaticValue|undefined{
 if(row.required!==true||row.default_expr!==null||row.generated!==""||row.identity!==""||row.writable!==true||row.foreign_key!==false)return;
 if(row.type_id===2950&&row.name==="id"&&row.single_primary===true)return "uuid";
 if(isAuditTimestamp(row.name,row.type_id)&&row.key_column===false)return "timestamp";
}
export function automaticUpdatedColumn(rows:readonly Record<string,unknown>[]):string|undefined{
 const candidates=rows.filter(r=>isUpdatedTimestamp(r.name)&&isAuditTimestamp(r.name,r.type_id)&&r.required===true&&r.foreign_key===false&&r.key_column===false);
 return candidates.length===1&&typeof candidates[0]!.name==="string"?candidates[0]!.name:undefined;
}
// Fixed expressions only. No SQL or expression from a client or project file.
export function automaticValueSql(kind:DatabaseAutomaticValue,type:string):string{
 if(kind==="uuid"&&type==="uuid")return "pg_catalog.gen_random_uuid()";
 if(kind==="timestamp"&&type==="timestamptz")return "pg_catalog.statement_timestamp()";
 if(kind==="timestamp"&&type==="timestamp")return "pg_catalog.timezone('UTC',pg_catalog.statement_timestamp())";
 throw Error("DATABASE_BROWSER_UNAVAILABLE");
}
