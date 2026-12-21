import {notFound} from "next/navigation";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {isQuickSupportAdmin} from "@/lib/build/quickSupport";
import SupportEditor from "./SupportEditor";

export const dynamic="force-dynamic";
export default async function SupportPage({params}:{params:Promise<{locale:string}>}){
  const {locale}=await params;
  const access=await loadCurrentBuildAccessSnapshot(undefined,{requireAuthority:true});
  if(!await isQuickSupportAdmin(prisma,access.userId))notFound();
  return <SupportEditor locale={locale}/>;
}
