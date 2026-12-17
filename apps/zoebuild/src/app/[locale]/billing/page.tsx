import {notFound,redirect} from "next/navigation";
import {supportedLocales} from "@zoeskoul/app-config";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {buildZoeBuildWebAuthenticateUrl} from "@/lib/webAuthHandoff";
import {loadOrActivateV1FreeAccount} from "@/lib/billing/v1FreeChatPresentation";
import BuilderBillingClient from "./BuilderBillingClient";
import styles from "./BillingPage.module.css";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export default async function BuilderBillingPage({params}:{params:Promise<{locale:string}>}){
 const {locale}=await params;
 if(!supportedLocales.some(v=>v===locale))notFound();
 const access=await loadCurrentBuildAccessSnapshot();
 if(!access.userId)redirect(buildZoeBuildWebAuthenticateUrl({locale,callbackUrl:`/${locale}/billing`}));
 const freeStatus=await loadOrActivateV1FreeAccount(access.userId);
 return <main className={styles.page}>
  <h1 className="text-base font-semibold tracking-tight">Billing</h1>
  <BuilderBillingClient locale={locale} freeStatus={freeStatus}/>
 </main>;
}
