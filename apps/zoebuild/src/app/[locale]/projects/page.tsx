import {supportCookie} from "@/lib/auth/supportSession";
import { buildZoeBuildWebAuthenticateUrl } from "@/lib/webAuthHandoff";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/lib/auth/buildHandoff";
import { redirect } from "next/navigation";

import {loadOrActivateV1FreeAccount} from "@/lib/billing/v1FreeChatPresentation";
import { isBuildActorAdmin } from "@/lib/build/buildActorAdmin";
import QuickZipImport from "@/components/builder/QuickZipImport";
import CreateBuildProjectClient from "@/components/builder/CreateBuildProjectClient";
import { ProjectCards } from "@/components/builder/ProjectCards";
import styles from "./ProjectsPage.module.css";

import { listBuildProjectsCommand } from "@zoeskoul/build-application";

import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { listOwnedProjectDeletions } from "@/lib/build/projectDeletionCommand";
import { prisma } from "@zoeskoul/platform-server/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ZoeBuildProjectsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const access = await loadCurrentBuildAccessSnapshot();

  if (!access.userId) {
    if((await supportCookie())!==undefined)return <main style={{padding:24}}>Support session expired or unavailable. Exit to Admin to start a new session.</main>;
    // An existing but unverifiable builder session must not trigger endless
    // automatic sign-in retries. The user can explicitly retry from a public page.
    if ((await cookies()).has(SESSION_COOKIE)) {
      redirect("/auth/handoff/error?reason=session_unavailable");
    }
    const callbackUrl = `/${locale}/projects`;
    redirect(
      buildZoeBuildWebAuthenticateUrl({
          callbackUrl,
          locale,
        }),
    );
  }

  await loadOrActivateV1FreeAccount(access.userId);
  const projects = await listBuildProjectsCommand({
    access,
    reader: createPrismaBuildProjectReader(prisma),
  });

  const canImportZip=await isBuildActorAdmin(prisma,access).catch(()=>false);
  const pendingDeletions=await listOwnedProjectDeletions(prisma,access.userId);

  return (
    <main className={styles.page}>
      <div className={styles.heading}>
        <div className="min-w-0">
          <h1 className={styles.title}>
            Your projects
          </h1>
        </div>

        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          {canImportZip?<QuickZipImport locale={locale}/>:null}
          <CreateBuildProjectClient />
        </div>
      </div>

      {pendingDeletions.length>0 ? (
        <section className={styles.empty} aria-label="Pending project deletion">
          <h2>Projects being deleted</h2>
          {pendingDeletions.map(project=>(<div key={project.buildProjectId}>
            <strong>{project.title}</strong>
            <p>{project.errorCode?"Cleanup is delayed. The project remains protected and the server will retry.":"Deletion is in progress. You can close this page."}</p>
          </div>))}
          <Link href={`/${locale}/projects`}>Refresh status</Link>
        </section>
      ):null}
      {projects.length === 0 ? (
        <section className={styles.empty}>
          <h2>Create your first project</h2>
          <p>
            Describe your application on the homepage. Zoé creates the workspace and starts generation. AI generation requires available credits and eligible access.
          </p>
        </section>
      ) : (
        <ProjectCards projects={projects} locale={locale}/>
      )}
    </main>
  );
}
