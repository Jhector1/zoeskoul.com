import type {AdminSession} from "@zoeskoul/db";
import {DATABASE_PAGE_SIZE,DATABASE_EDIT_VALUE_BYTES,validDatabaseIdentifier,type DatabaseReferenceChoices} from "./projectDatabaseBrowserContract";
import {quoteDatabaseIdentifier as q} from "./projectDatabaseRecordEdit";
const keyTypes=new Set([20,21,23,25,1043,2950]);
const labels=["displayName","display_name","name","title","label","reference","sku","code","username"];
// Resolve only a real, validated single-column FK. No client-selected target
// relation, arbitrary expression, foreign table or generated type output.
const relationship=`SELECT t.oid::text AS oid,t.relname AS table_name,b.attname AS key_name,b.atttypid::integer AS type_id
 FROM pg_catalog.pg_constraint f JOIN pg_catalog.pg_attribute a ON a.attrelid=f.conrelid AND a.attnum=f.conkey[1]
 JOIN pg_catalog.pg_class t ON t.oid=f.confrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_attribute b ON b.attrelid=t.oid AND b.attnum=f.confkey[1]
 WHERE f.contype='f' AND f.convalidated AND cardinality(f.conkey)=1 AND cardinality(f.confkey)=1
 AND f.conrelid=$1::oid AND a.attname=$2 AND NOT a.attisdropped AND NOT b.attisdropped
 AND a.atttypid=b.atttypid AND b.attgenerated='' AND n.nspname='public' AND t.relkind='r'
 AND t.relam=(SELECT oid FROM pg_catalog.pg_am WHERE amname='heap') AND NOT t.relrowsecurity AND NOT t.relforcerowsecurity
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid=t.oid OR h.inhparent=t.oid)
 AND pg_catalog.pg_get_userbyid(t.relowner)=$3 AND has_table_privilege(t.oid,'SELECT') AND has_column_privilege(t.oid,b.attnum,'SELECT') LIMIT 2`;
export async function databaseReferenceChoices(session:AdminSession,input:{oid:string;column:string;migrationRole:string;offset:number;search?:string;selected?:string},lock:(table:string)=>Promise<{oid:string;name:string}>):Promise<DatabaseReferenceChoices|undefined>{
 const args=[input.oid,input.column,input.migrationRole];
 const first=await session.query(relationship,args),r=first.rows[0];
 if(first.rows.length!==1||!r||typeof r.oid!=="string"||!/^\d+$/.test(r.oid)||!validDatabaseIdentifier(r.table_name)||!validDatabaseIdentifier(r.key_name)||typeof r.type_id!=="number"||!keyTypes.has(r.type_id))return;
 const target=await lock(r.table_name);if(target.oid!==r.oid)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const checked=await session.query(relationship,args);
 if(checked.rows.length!==1||JSON.stringify(checked.rows[0])!==JSON.stringify(r))throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const metadata=await session.query(`SELECT attname AS name FROM pg_catalog.pg_attribute WHERE attrelid=$1::oid AND attnum>0 AND NOT attisdropped AND attgenerated='' AND atttypid IN (25,1043) AND has_column_privilege(attrelid,attnum,'SELECT') AND attname::text=ANY($2::text[])`,[r.oid,labels]);
 const label=labels.find(l=>l!==r.key_name&&metadata.rows.some(c=>c.name===l));
 const key=`(${q(r.key_name)}::pg_catalog.text COLLATE pg_catalog."C")`,display=label?`(${q(label)}::pg_catalog.text COLLATE pg_catalog."C")`:key;
 const params:unknown[]=[DATABASE_PAGE_SIZE+1,input.offset];
 const search=input.search?(params.push(input.search),` AND (pg_catalog.strpos(pg_catalog.lower(${display}),pg_catalog.lower($3::pg_catalog.text COLLATE pg_catalog."C"))>0 OR pg_catalog.strpos(pg_catalog.lower(${key}),pg_catalog.lower($3::pg_catalog.text COLLATE pg_catalog."C"))>0)`):"";
 const projection=`SELECT ${key} AS value,pg_catalog.left(${display},160) AS label FROM ONLY ${target.name} WHERE ${key} IS NOT NULL AND pg_catalog.octet_length(${key}) BETWEEN 1 AND ${DATABASE_EDIT_VALUE_BYTES}`;
 const result=await session.query(`${projection}${search} ORDER BY ${display} NULLS LAST,${key} LIMIT $1 OFFSET $2`,params);
 const valid=(v:Record<string,unknown>)=>typeof v.value==="string"&&v.value.length>0&&new TextEncoder().encode(v.value).length<=DATABASE_EDIT_VALUE_BYTES&&(v.label===null||typeof v.label==="string"&&v.label.length<=320);
 const option=(v:Record<string,unknown>)=>({value:v.value as string,label:typeof v.label==="string"&&v.label.trim()?v.label:v.value as string});
 if(result.rows.length>DATABASE_PAGE_SIZE+1||!result.rows.every(valid))throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const options=result.rows.slice(0,DATABASE_PAGE_SIZE).map(option);
 let selected=options.find(v=>v.value===input.selected);
 if(input.selected&&!selected){const exact=await session.query(`${projection} AND ${key}=$1::pg_catalog.text LIMIT 2`,[input.selected]);if(exact.rows.length>1||!exact.rows.every(v=>valid(v)&&v.value===input.selected))throw Error("DATABASE_BROWSER_UNAVAILABLE");if(exact.rows[0])selected=option(exact.rows[0]);}
 return {table:r.table_name,keyColumn:r.key_name,...(label?{labelColumn:label}:{}),options,...(selected?{selected}:{}),more:result.rows.length>DATABASE_PAGE_SIZE&&input.offset<10000};
}
