import { ZoeBuildLanding } from "@/components/builder/ZoeBuildLanding";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { initialHomepageAttemptScope } from "@/lib/build/initialBuildGenerationAuthority";
import {Suspense} from "react";
import {cookies} from "next/headers";
import Link from "next/link";
import {APP_PREFERENCES_COOKIE_NAME,DEFAULT_APP_PREFERENCES,parsePreferencesCookieValue} from "@zoeskoul/preferences";
import {listBuildProjectsCommand} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {ProjectCards} from "@/components/builder/ProjectCards";
import styles from "@/components/builder/ZoeBuildLanding.module.css";
export const dynamic = "force-dynamic";
async function RecentProjects({access}:{access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>}) {
  const locale=(parsePreferencesCookieValue((await cookies()).get(APP_PREFERENCES_COOKIE_NAME)?.value)??DEFAULT_APP_PREFERENCES).locale;
  const projects=access.userId?await listBuildProjectsCommand({access,reader:createPrismaBuildProjectReader(prisma,{recentLimit:4})}).catch(()=>[]):[];
  return projects.length? <section className={styles.recent} aria-label="Recent projects"><div className={styles.recentHeading}><h2>Recent projects</h2>{projects.length>3?<Link href={`/${locale}/projects`}>See more</Link>:null}</div><ProjectCards projects={projects.slice(0,3)} locale={locale}/></section>:null;
}
export default async function ZoeBuildHomePage() {
  const access=await loadCurrentBuildAccessSnapshot();
  return <ZoeBuildLanding attemptScope={access.userId?initialHomepageAttemptScope(access.userId):null} recentProjects={access.userId?<Suspense fallback={null}><RecentProjects access={access}/></Suspense>:null}/>;
}
