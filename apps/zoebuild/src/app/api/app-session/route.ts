import {readSupportContext,supportCookie} from "@/lib/auth/supportSession";
import { cookies } from "next/headers";
import { EMPTY_SESSION, SESSION_COOKIE, readBuilderSession } from "@/lib/auth/buildHandoff";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  if((await supportCookie())!==undefined){
    try{return Response.json((await readSupportContext())?.session??EMPTY_SESSION,{headers:{"Cache-Control":"no-store, private"}});}
    catch{return Response.json(EMPTY_SESSION,{status:503,headers:{"Cache-Control":"no-store, private"}});}
  }
  const store = await cookies();
  const value = store.get(SESSION_COOKIE)?.value;
  const session = value ? await readBuilderSession(value) : EMPTY_SESSION;
  return Response.json(session, { headers: { "Cache-Control": "no-store, private" } });
}
