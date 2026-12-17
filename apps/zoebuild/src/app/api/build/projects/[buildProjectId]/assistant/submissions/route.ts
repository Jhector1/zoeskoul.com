import {readZoeGenerationCommandReceipt,submitZoeGenerationCommand} from "@/lib/build/zoeGenerationSubmissionHttp";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  return submitZoeGenerationCommand(req,ctx);
}

export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  return readZoeGenerationCommandReceipt(req,ctx);
}
