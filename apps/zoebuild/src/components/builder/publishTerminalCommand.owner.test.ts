import {test,expect} from "vitest";
import {readFileSync} from "node:fs";
import {publicationCommandInProgress} from "./publicationCommandState";
test("only an active command blocks another publication, with separate pending operation and history guards",()=>{
 for(const status of [undefined,"succeeded","failed","canceled"] as const)expect(publicationCommandInProgress(status)).toBe(false);
 for(const status of ["queued","running"] as const)expect(publicationCommandInProgress(status)).toBe(true);
 const source=readFileSync(new URL("./PublishProjectButton.tsx",import.meta.url),"utf8");
 expect(source).toContain('from "./publicationCommandState"');expect(source).toContain("publicationCommandInProgress(history.command?.status)");
 expect(source).toContain("history?.pending ?");
 expect(source).toContain("history.pending && !history.supersessionAvailable");expect(source).toContain("if (operation.current || publishBlocked)");
 const settings=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx",import.meta.url),"utf8");
 expect(settings).not.toContain("<PublishProjectButton");expect(settings).not.toContain(">View site</a>");
 expect(source).toContain("disabled={blocked}");
});

test("pending publication stays visible and can recover from the modebar without a second publish",()=>{
 const source=readFileSync(new URL("./PublishProjectButton.tsx",import.meta.url),"utf8");
 expect(source).toContain('if(recovering)void manage("recover",null);else void publish()');
 expect(source).toContain('(publishBlocked&&!recovering)');
 expect(source).toContain('onClick={()=>dialog.current?.showModal()}');
 expect(source).toContain('history?.pending?.operationId,publishing,managing');
 expect(source).toContain('if(!state.pending&&!publicationCommandInProgress(state.command?.status)&&!managementBusy(state))return;');
 expect(source).toContain('history?.managementCommand?.status,history?.pending?.operationId,publishing,managing');
 expect(source).toContain('function managementBusy(history:HistoryView|null|undefined){return publicationCommandInProgress(history?.managementCommand?.status);}');
});

test("publication history presents the reserved public address rather than its internal hostname",()=>{
 const source=readFileSync(new URL("./PublishProjectButton.tsx",import.meta.url),"utf8");
 const server=readFileSync(new URL("../../../../zoehosting/src/publication/management.ts",import.meta.url),"utf8");
 // The consolidated history exposes the reserved public address only while
 // no active deployment exists. The active site link is already in the header.
 expect(source).toContain('!history?.active && history?.publicHostname ? <p className={styles.releaseMeta}>Reserved address: {history.publicHostname}</p> : null');
 expect(source).toContain('history?.publicHostname?<p className={styles.address}>{history.publicHostname} · Reserved address</p>');
 expect(source).not.toContain('history.hostname}');
 expect(server).toContain('publicHostname:hostname?new URL(publicUrl(hostname,s.publicOrigin)).hostname:null');
});

 test("deployment management remains outside collapsed retained history",()=>{
 const source=readFileSync(new URL("./PublishProjectButton.tsx",import.meta.url),"utf8");
 const history=source.slice(source.indexOf("export function PrivateDeploymentHistory()"),source.indexOf("export function PublishProjectButton("));
 const collapse=history.indexOf("<details className={styles.retainedReleases}>");
 expect(collapse).toBeGreaterThan(0);
 for(const action of ['manage("recover",null)','manage("retry",null)','manage("unpublish",null)','refreshHistory()']){
   expect(history.indexOf(action)).toBeGreaterThan(-1);
   expect(history.indexOf(action)).toBeLessThan(collapse);
 }
 expect(history.indexOf('manage("restore",release.deploymentId)')).toBeGreaterThan(collapse);
 const settings=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx",import.meta.url),"utf8");
 expect(settings).toContain('aria-label="Deployment history"');
 expect(settings).not.toContain('aria-label="Website status"');
 expect(settings).not.toContain('<h3>Website status</h3>');
 });
