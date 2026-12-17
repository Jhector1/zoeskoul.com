import {createHash} from "node:crypto";
import type {ExpectedMigration} from "./standaloneVerificationMigrationJournal";

// Deliberately small V1 SQL grammar. Emit SQL from recognized tokens rather than
// executing arbitrary candidate text. Unsupported migrations remain private drafts.
const denied=()=>Error("APP_DATABASE_ADDITIVE_MIGRATION_UNSUPPORTED");
const tokenPattern=/\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\x00]|"")*"|'(?:[^'\\\x00]|'')*'|[A-Za-z_][A-Za-z_0-9]*|-?\d+(?:\.\d+)?|<=|>=|<>|!=|[(),;.<>=]/y;
function tokenize(sql:string):string[]{
 const tokens:string[]=[];let offset=0;
 while(offset<sql.length){tokenPattern.lastIndex=offset;const m=tokenPattern.exec(sql);if(!m||!m[0].length)throw denied();offset=tokenPattern.lastIndex;const t=m[0];if(/^\s|^--|^\/\*/.test(t)){if(t.startsWith("/*")&&t.slice(2,-2).includes("/*"))throw denied();continue;}tokens.push(t);}
 return tokens;
}
export function compileAdditiveMigrationSql(sql:string):string[]{
 const ts=tokenize(sql);let i=0;
 const peek=()=>ts[i]?.toUpperCase();
 function accept(t:string){if(peek()!==t)return false;i++;return true;}
 function take(t:string){if(!accept(t))throw denied();return t;}
 function identifier(){const t=ts[i++];if(!t||!/^"[A-Za-z_][A-Za-z_0-9]*"$/.test(t)||Buffer.byteLength(t.slice(1,-1))>63||/^"(?:pg_|_prisma_migrations")/i.test(t))throw denied();return t;}
 function table(){const name=identifier();if(accept(".")){if(name!== '"public"')throw denied();return '"public".'+identifier();}return '"public".'+name;}
 function literal(){const t=ts[i++];if(!t||!(/^-?\d+(?:\.\d+)?$/.test(t)||/^'(?:[^'\\\x00]|'')*'$/.test(t)||/^(TRUE|FALSE|NULL|CURRENT_TIMESTAMP)$/i.test(t)))throw denied();return t;}
 function column(){
  const name=identifier(),type=peek();
  if(!type||!['TEXT','INTEGER','BIGINT','SMALLINT','SERIAL','BIGSERIAL','SMALLSERIAL','BOOLEAN','REAL','DOUBLE','DECIMAL','NUMERIC','VARCHAR','CHAR','TIMESTAMP','TIMESTAMPTZ','DATE','TIME','JSON','JSONB','UUID','BYTEA'].includes(type))throw denied();i++;
  let spec=type;if(type==='DOUBLE')spec+=' '+take('PRECISION');
  if(accept('(')){if(!['DECIMAL','NUMERIC','VARCHAR','CHAR','TIMESTAMP','TIMESTAMPTZ','TIME'].includes(type))throw denied();const n=ts[i++];if(!n||!/^\d+$/.test(n))throw denied();spec+='('+n;if(accept(',')){if(!['DECIMAL','NUMERIC'].includes(type))throw denied();const k=ts[i++];if(!k||!/^\d+$/.test(k))throw denied();spec+=','+k;}take(')');spec+=')';}
  let result=name+' '+spec;let nullable=false,defaulted=false;
  for(;;){if(accept('NOT')){if(nullable)throw denied();nullable=true;result+=' NOT '+take('NULL');}else if(accept('DEFAULT')){if(defaulted)throw denied();defaulted=true;result+=' DEFAULT '+literal();}else break;}
  return result;
 }
 function columns(){take('(');const names=[identifier()];while(accept(','))names.push(identifier());take(')');return '('+names.join(', ')+')';}
 // CHECK on newly created tables only. Reconstruct a small expression
 // grammar; never forward arbitrary functions, casts, operators or subqueries.
 function checkExpression(){
  let depth=0;
  function value(){const t=ts[i];if(t?.startsWith('"'))return identifier();const v=literal();if(/^(CURRENT_TIMESTAMP|NULL)$/i.test(v))throw denied();return v;}
  function atom():string{
   if(accept('(')){if(++depth>16)throw denied();const e=or();take(')');depth--;return '('+e+')';}
   const left=identifier();
   if(accept('IS')){const not=accept('NOT');return left+' IS '+(not?'NOT ':'')+take('NULL');}
   const not=accept('NOT');
   if(accept('IN')){take('(');const values=[value()];while(accept(','))values.push(value());take(')');return left+(not?' NOT IN (':' IN (')+values.join(', ')+')';}
   if(not)throw denied();const op=peek();if(!op||!['=','<>','!=','<','<=','>','>='].includes(op))throw denied();i++;return left+' '+op+' '+value();
  }
  function and():string{let e=atom();while(accept('AND'))e+=' AND '+atom();return e;}
  function or():string{let e=and();while(accept('OR'))e+=' OR '+and();return e;}
  take('(');const expression=or();take(')');return '('+expression+')';
 }
 function constraint(foreignOnly=false){
  take('CONSTRAINT');const name=identifier();
  if(!foreignOnly&&accept('PRIMARY'))return 'CONSTRAINT '+name+' PRIMARY '+take('KEY')+' '+columns();
  if(!foreignOnly&&accept('UNIQUE'))return 'CONSTRAINT '+name+' UNIQUE '+columns();
  if(!foreignOnly&&accept('CHECK'))return 'CONSTRAINT '+name+' CHECK '+checkExpression();
  take('FOREIGN');take('KEY');const local=columns();take('REFERENCES');let result='CONSTRAINT '+name+' FOREIGN KEY '+local+' REFERENCES '+table()+' '+columns();
  const events=new Set<string>();while(accept('ON')){const event=peek();if(event!=='DELETE'&&event!=='UPDATE'||events.has(event))throw denied();i++;events.add(event);let action:string;if(accept('CASCADE'))action='CASCADE';else if(accept('RESTRICT'))action='RESTRICT';else if(accept('NO'))action='NO '+take('ACTION');else {take('SET');if(accept('NULL'))action='SET NULL';else action='SET '+take('DEFAULT');}result+=' ON '+event+' '+action;}
  return result;
 }
 const statements:string[]=[];
 while(i<ts.length){
  let result:string;
  if(accept('CREATE')){
   if(accept('TABLE')){const name=table();take('(');const parts=[column()];while(accept(','))parts.push(peek()==='CONSTRAINT'?constraint():column());take(')');result='CREATE TABLE '+name+' ('+parts.join(', ')+')';}
   else {const unique=accept('UNIQUE');take('INDEX');const name=identifier();take('ON');result='CREATE '+(unique?'UNIQUE ':'')+'INDEX '+name+' ON '+table()+' '+columns();}
  }else if(accept('ALTER')){take('TABLE');const name=table();const additions:string[]=[];do{take('ADD');additions.push(accept('COLUMN')?'ADD COLUMN '+column():'ADD '+constraint(true));}while(accept(','));result='ALTER TABLE ONLY '+name+' '+additions.join(', ');}
  else throw denied();
  take(';');statements.push(result+';');
 }
 if(!statements.length)throw denied();return statements;
}
export type TrustedAdditiveMigration=Readonly<{name:string;checksum:string;statements:readonly string[]}>;
/** Exact append-only source, independently hashed against the canonical history. */
export function compilePendingAdditiveMigrations(files:readonly Readonly<{path:string;content:string}>[],baseline:readonly ExpectedMigration[],history:readonly ExpectedMigration[]):TrustedAdditiveMigration[]{
 if(!baseline.length||baseline.length>history.length||baseline.some((m,i)=>m.name!==history[i]?.name||m.checksum!==history[i]?.checksum))throw denied();
 return compileExactAdditiveMigrations(files,history.slice(baseline.length));
}
/** First-publication compiler; callers must independently prove pristine schema. */
export function compileInitialAdditiveMigrations(files:readonly Readonly<{path:string;content:string}>[],history:readonly ExpectedMigration[]):TrustedAdditiveMigration[]{
 if(!history.length||files.filter(f=>f.path.startsWith("prisma/migrations/")&&f.path.endsWith("/migration.sql")).length!==history.length)throw denied();
 return compileExactAdditiveMigrations(files,history);
}
function compileExactAdditiveMigrations(files:readonly Readonly<{path:string;content:string}>[],history:readonly ExpectedMigration[]):TrustedAdditiveMigration[]{
 return history.map(m=>{
  const path=`prisma/migrations/${m.name}/migration.sql`,matches=files.filter(f=>f.path===path);
  if(!/^[A-Za-z0-9_-]{1,255}$/.test(m.name)||matches.length!==1||createHash('sha256').update(matches[0]!.content,'utf8').digest('hex')!==m.checksum)throw denied();
  return {name:m.name,checksum:m.checksum,statements:compileAdditiveMigrationSql(matches[0]!.content)};
 });
}

/** Online production evolution is narrower than isolated/initial migration.
 * Only newly created tables and their own indexes/constraints may be touched.
 * The canonical compiler already rejects arbitrary expressions and DML.
 * Existing application tables must remain compatible with the live release. */
export function compileOnlineProductionMigrations(files:readonly Readonly<{path:string;content:string}>[],baseline:readonly ExpectedMigration[],history:readonly ExpectedMigration[]):TrustedAdditiveMigration[]{
 const plan=compilePendingAdditiveMigrations(files,baseline,history);
 const created=new Set<string>();
 for(const migration of plan)for(const statement of migration.statements){
  const table=/^CREATE TABLE "public"\.("[A-Za-z_][A-Za-z_0-9]*") \(/.exec(statement)?.[1];
  if(table){if(created.has(table)||/^"(?:_prisma_|__drizzle)/i.test(table))throw denied();created.add(table);}
  else{
   const target=/^CREATE (?:UNIQUE )?INDEX "[A-Za-z_][A-Za-z_0-9]*" ON "public"\.("[A-Za-z_][A-Za-z_0-9]*") \(/.exec(statement)?.[1]??/^ALTER TABLE ONLY "public"\.("[A-Za-z_][A-Za-z_0-9]*") ADD /.exec(statement)?.[1];
   if(!target||!created.has(target))throw denied();
  }
  // PostgreSQL may install triggers on referenced tables. Do not add a
  // reference to a pre-existing table, even if the FK is on a new table.
  for(const match of statement.matchAll(/\bREFERENCES "public"\.("[A-Za-z_][A-Za-z_0-9]*") /g))if(!created.has(match[1]!))throw denied();
 }
 return plan;
}
