import Link from "next/link";
import type {BuildProjectSummaryRecord} from "@zoeskoul/build-application";
import {DeleteBuildProjectButton} from "./DeleteBuildProjectButton";
import {ProjectCardActions} from "./ProjectCardActions";
import {ProjectHomepageThumbnail} from "./ProjectHomepageThumbnail";
import {projectThumbnailEnabled} from "@/lib/build/projectThumbnail";
import styles from "../../app/[locale]/projects/ProjectsPage.module.css";

/** Server-rendered metadata only; both dashboards share one card and lazy thumbnail. */
export function ProjectCards({projects,locale}:{projects:readonly BuildProjectSummaryRecord[];locale:string}){
 return <section className={styles.grid} aria-label="Projects">
          {projects.map((project,index) => {
            const href = `/${locale}/projects/${encodeURIComponent(project.buildProjectId)}`;
            const hasSavedVersion=project.sourceVersion>0;
            const published=project.publishedSourceVersion;
            const publicationLabel=published===undefined?"Status unavailable":published===null?"Draft":published===project.sourceVersion?"Published":"Published · changes";
            return (
              <article key={project.buildProjectId} className={styles.card}>
                {/* Next auto-prefetch stops at the dynamic route's loading boundary. */}
                <Link href={href} className={styles.cardLink} prefetch={index<3 ? null : false}>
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
                    </div>
                    <div className={styles.details}>
                      <span className={styles.publicationStatus} data-published={typeof published==="number"} title={typeof published==="number"?`Committed publication · revision ${published}`:"No confirmed publication"}><span aria-hidden="true"/>{publicationLabel}</span>
                      <span>{hasSavedVersion?`R${project.sourceVersion}`:"No saved revision"}</span>
                      <time dateTime={project.updatedAt}>{new Date(project.updatedAt).toLocaleDateString(locale === "fr" ? "fr-FR" : locale === "ht" ? "ht-HT" : "en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}</time>
                    </div>
                  </div>
                </Link>
                <ProjectCardActions href={href} title={project.title} refreshThumbnailHref={hasSavedVersion && projectThumbnailEnabled() && project.stackId === "tanstack-start-v1" ? `${href}?refreshThumbnail=${project.sourceVersion}` : undefined}>
                  <DeleteBuildProjectButton variant="menu" buildProjectId={project.buildProjectId} title={project.title} />
                </ProjectCardActions>
              </article>
            );
          })}
 </section>;
}
