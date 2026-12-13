import { buildZoeBuildWebAuthenticateUrl } from "@/lib/webAuthHandoff";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/lib/auth/buildHandoff";
import { redirect } from "next/navigation";

import {loadOrActivateV1FreeAccount} from "@/lib/billing/v1FreeChatPresentation";
import CreateBuildProjectClient from "@/components/builder/CreateBuildProjectClient";
import { DeleteBuildProjectButton } from "@/components/builder/DeleteBuildProjectButton";
import { ProjectCardActions } from "@/components/builder/ProjectCardActions";
import styles from "./ProjectsPage.module.css";
import { ProjectHomepageThumbnail } from "@/components/builder/ProjectHomepageThumbnail";
import { projectThumbnailEnabled } from "@/lib/build/projectThumbnail";

import { listBuildProjectsCommand } from "@zoeskoul/build-application";

import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { listOwnedProjectDeletions } from "@/lib/build/projectDeletionCommand";
import { prisma } from "@zoeskoul/platform-server/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function statusLabel(value: string) {
  return value.replaceAll("_", " ");
}

export default async function ZoeBuildProjectsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const access = await loadCurrentBuildAccessSnapshot();

  if (!access.userId) {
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

  const pendingDeletions=await listOwnedProjectDeletions(prisma,access.userId);

  return (
    <main className={styles.page}>
      <div className={styles.heading}>
        <div className="min-w-0">
          <h1 className={styles.title}>
            Your projects
          </h1>
        </div>

        <CreateBuildProjectClient />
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
        <section className={styles.grid} aria-label="Projects">
          {projects.map((project) => {
            const href = `/${locale}/projects/${encodeURIComponent(project.buildProjectId)}`;
            const hasSavedVersion=project.sourceVersion>0;
            return (
              <article key={project.buildProjectId} className={styles.card}>
                <Link href={href} className={styles.cardLink}>
                  <ProjectHomepageThumbnail
                    key={`${project.buildProjectId}:${project.sourceVersion}`}
                    title={project.title}
                    sourceVersion={project.sourceVersion}
                    enabled={hasSavedVersion && projectThumbnailEnabled() && project.stackId === "tanstack-start-v1"}
                    src={`/api/build/projects/${encodeURIComponent(project.buildProjectId)}/thumbnail/${project.sourceVersion}`}
                  />
                  <div className={styles.metadata}>
                    <div className={styles.cardHeading}>
                      <h2 title={project.title}>{project.title}</h2>
                      <span className={styles.status} title={statusLabel(project.status)}>{statusLabel(project.status)}</span>
                    </div>
                    <div className={styles.details}>
                      <span className={styles.stack} title={project.stackId ?? "Stack pending"}>{project.stackId === "tanstack-start-v1" ? "TanStack" : project.stackId ?? "Stack pending"}</span>
                      <span>{hasSavedVersion?`Version ${project.sourceVersion}`:"Creating application"}</span>
                      <time dateTime={project.updatedAt}>{new Date(project.updatedAt).toLocaleDateString(locale === "fr" ? "fr-FR" : locale === "ht" ? "ht-HT" : "en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}</time>
                    </div>
                  </div>
                </Link>
                <ProjectCardActions href={href} title={project.title} refreshThumbnailHref={hasSavedVersion && projectThumbnailEnabled() && process.env.NEXT_PUBLIC_ZOEBUILD_PROJECT_THUMBNAILS_ENABLED === "true" && project.stackId === "tanstack-start-v1" ? `${href}?refreshThumbnail=${project.sourceVersion}` : undefined}>
                  <DeleteBuildProjectButton variant="menu" buildProjectId={project.buildProjectId} title={project.title} />
                </ProjectCardActions>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}
