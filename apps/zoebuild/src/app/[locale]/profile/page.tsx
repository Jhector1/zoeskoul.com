import Link from "next/link";
import {notFound,redirect} from "next/navigation";
import {supportedLocales} from "@zoeskoul/app-config";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {buildZoeBuildWebAuthenticateUrl} from "@/lib/webAuthHandoff";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const text={en:{profile:"Profile",account:"Your shared Zoéskoul account",name:"Name",email:"Email",edit:"Edit account details",projects:"Projects",billing:"Billing",back:"Back to ZoeBuild"},fr:{profile:"Profil",account:"Votre compte Zoéskoul partagé",name:"Nom",email:"Adresse e-mail",edit:"Modifier le compte",projects:"Projets",billing:"Facturation",back:"Retour à ZoeBuild"},ht:{profile:"Pwofil",account:"Kont Zoéskoul ou pataje",name:"Non",email:"Imèl",edit:"Modifye kont lan",projects:"Pwojè",billing:"Faktirasyon",back:"Retounen sou ZoeBuild"}} as const;
export default async function ZoeBuildProfilePage({params}:{params:Promise<{locale:string}>}){
 const {locale}=await params;
 if(!supportedLocales.some(v=>v===locale))notFound();
 const access=await loadCurrentBuildAccessSnapshot();
 if(!access.userId)redirect(buildZoeBuildWebAuthenticateUrl({locale,callbackUrl:`/${locale}/profile`}));
 const user=await prisma.user.findUnique({where:{id:access.userId},select:{name:true,email:true,image:true}});
 if(!user)notFound();
 const t=text[locale as keyof typeof text]??text.en;
 const accountUrl=new URL(`/${locale}/profile`,resolveZoeBuildOrigins().websiteOrigin).toString();
 return <main className="mx-auto w-full max-w-[640px] px-4 py-8 text-[var(--zb-text)]">
  <Link href={`/${locale}`} className="ui-btn-ide-ghost mb-4">← {t.back}</Link>
  <h1 className="text-base font-semibold">{t.profile}</h1><p className="mt-1 text-xs text-[var(--zb-muted)]">{t.account}</p>
  <section className="mt-5 rounded-lg border border-[var(--zb-border)] bg-[var(--zb-surface)] p-4">
   <div className="flex items-center gap-3">{user.image?<img src={user.image} alt="" className="h-10 w-10 rounded-full object-cover"/>:<span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--zb-border)] text-sm">{(user.name??user.email??"U").slice(0,1).toUpperCase()}</span>}<div className="min-w-0"><div className="truncate text-sm font-semibold">{user.name??"—"}</div><div className="break-all text-xs text-[var(--zb-muted)]">{user.email??"—"}</div></div></div>
   <dl className="my-4 grid gap-3 text-sm"><div><dt className="text-xs text-[var(--zb-muted)]">{t.name}</dt><dd className="break-words">{user.name??"—"}</dd></div><div><dt className="text-xs text-[var(--zb-muted)]">{t.email}</dt><dd className="break-all">{user.email??"—"}</dd></div></dl>
   <a href={accountUrl} className="ui-btn-secondary">{t.edit}</a>
  </section>
  <nav aria-label={t.profile} className="mt-4 flex flex-wrap gap-2"><Link href={`/${locale}/projects`} className="ui-btn-ide-border">{t.projects}</Link><Link href={`/${locale}/billing`} className="ui-btn-ide-border">{t.billing}</Link></nav>
 </main>;
}
