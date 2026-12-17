import {stopZoeEdit,readZoeEdit,applyZoeEdit} from "@/lib/build/zoeAssistantEditService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = {params: Promise<{buildProjectId: string}>};
export async function POST(req: Request, ctx: Context) {
  return stopZoeEdit(req,ctx);
}
export async function GET(req: Request, ctx: Context) {return readZoeEdit(req,ctx);}
export async function PATCH(req: Request, ctx: Context) {return applyZoeEdit(req,ctx);}
