import {notFound,redirect} from "next/navigation";
import {supportedLocales} from "@zoeskoul/app-config";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {buildZoeBuildWebAuthenticateUrl} from "@/lib/webAuthHandoff";
import BuilderBillingClient from "./BuilderBillingClient";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export default async function BuilderBillingPage({params}:{params:Promise<{locale:string}>}){
 const {locale}=await params;
 if(!supportedLocales.some(v=>v===locale))notFound();
 const access=await loadCurrentBuildAccessSnapshot();
 if(!access.userId)redirect(buildZoeBuildWebAuthenticateUrl({locale,callbackUrl:`/${locale}/billing`}));
 return <main className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6">
  <h1 className="text-xl font-semibold tracking-tight">Billing & AI credits</h1>
  <p className="mt-1 text-sm opacity-75">Manage credits, subscription, payment methods and invoices. Storefront payments remain separate.</p>
  <BuilderBillingClient locale={locale}/>
 </main>;
}
