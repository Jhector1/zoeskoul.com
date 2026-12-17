// Client generation needs a syntactically valid datasource but does not query it.
// Scope the inert fallback to this fixed generate command, never migrations.
import {spawnSync} from "node:child_process";
const command=process.platform==="win32"?"prisma.cmd":"prisma";
const result=spawnSync(command,["generate","--schema","../../packages/db/prisma/schema.prisma"],{
  stdio:"inherit",env:{...process.env,DATABASE_URL:process.env.DATABASE_URL||"postgresql://unused:unused@127.0.0.1:1/unused"},
  shell:process.platform==="win32"
});
if(result.error)throw result.error;
process.exitCode=result.status??1;
