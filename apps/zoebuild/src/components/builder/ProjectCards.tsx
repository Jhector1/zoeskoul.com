import Link from "next/link";
import type {BuildProjectSummaryRecord} from "@zoeskoul/build-application";
import {DeleteBuildProjectButton} from "./DeleteBuildProjectButton";
import {ProjectCardActions} from "./ProjectCardActions";
import {ProjectHomepageThumbnail} from "./ProjectHomepageThumbnail";
import {projectThumbnailEnabled} from "@/lib/build/projectThumbnail";
import styles from "../../app/[locale]/projects/ProjectsPage.module.css";

function statusLabel(value:string){return value.replaceAll("_"," ");}
/** Server-rendered metadata only; both dashboards share one card and lazy thumbnail. */
export function ProjectCards({projects,locale}:{projects:readonly BuildProjectSummaryRecord[];locale:string}){
 return <section className={styles.grid} aria-label="Projects">
          {projects.map((project) => {
            const href = `/${locale}/projects/${encodeURIComponent(project.buildProjectId)}`;
            const hasSavedVersion=project.sourceVersion>0;
            const published=project.publishedSourceVersion??null;
            const publicationLabel=published===null?statusLabel(project.status):"Published";
            return (
              <article key={project.buildProjectId} className={styles.card}>
                <Link href={href} className={styles.cardLink} prefetch={false}>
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
                      <span className={styles.status} title={published===null?publicationLabel:`Committed publication: source revision ${published}`}>{publicationLabel}</span>
                    </div>
                    <div className={styles.details}>
                      <span className={styles.stack} title={project.stackId ?? "Stack pending"}>{project.stackId === "tanstack-start-v1" ? "TanStack" : project.stackId ?? "Stack pending"}</span>
                      <span>{hasSavedVersion?`Revision ${project.sourceVersion}`:"Creating application"}</span>
                      {published!==null&&published!==project.sourceVersion&&<span>Unpublished changes</span>}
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
