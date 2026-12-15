"use client";

import { useState,type ReactNode } from "react";
import { useAppPreferences } from "@zoeskoul/preferences/react";
import { getOrCreateAiBrowserAttempt } from "@/lib/build/aiBrowserAttemptRecovery";
import { parseInitialBuildGeneration, readInitialBuildLaunchReceipt } from "@/lib/build/initialBuildGenerationContract";
import { ZoeBuildPromptComposer, type ZoeBuildPromptSubmission } from "./ZoeBuildPromptComposer";
import styles from "./ZoeBuildLanding.module.css";
import { ZoeBuildSkeleton } from "./ZoeBuildSkeleton";

const HOME_ACTION_WORDS = ["build", "design", "launch"] as const;

export function ZoeBuildLanding({attemptScope,recentProjects}:{attemptScope:string|null;recentProjects?:ReactNode}) {
  const {preferences}=useAppPreferences();
  const locale=preferences.locale==="fr"||preferences.locale==="ht"?preferences.locale:"en";
  const [planning, setPlanning] = useState(false);

  async function prompt(submission: ZoeBuildPromptSubmission) {
    if(!attemptScope)throw Error("Sign in, then submit your request to create an application.");
    // Never discard an attachment or send a text-only substitute. Durable
    // attachment admission is the next extension of this same launch path.
    if(submission.files.length)throw Error("Automatic generation with attachments is not available yet. Your prompt and files are retained in this composer.");
    const text=submission.prompt.trim();
    if(!parseInitialBuildGeneration({operationId:"00000000-0000-4000-8000-000000000000",prompt:text}))throw Error("Enter a valid project instruction (up to 8,000 characters).");
    setPlanning(true);
    try {
      const attempt=await getOrCreateAiBrowserAttempt({storage:window.sessionStorage,projectId:attemptScope,sourceVersion:1,
        prompt:text,files:[],previousInstructions:[],conversation:[]});
      const response=await fetch("/api/build/projects",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-ZoeBuild-Initial-Owner-Scope":attemptScope},
        body:JSON.stringify({initialGeneration:{operationId:attempt.id,prompt:text}})});
      const payload=await response.json().catch(()=>null);
      const launch=readInitialBuildLaunchReceipt(payload,attempt.id);
      if(!response.ok||!launch)throw Error(typeof payload?.message==="string"?payload.message:"Project creation could not be confirmed. Retry the same instruction.");
      // Retain the home attempt until the owner-verified editor receives it.
      // No prompt, file content or credential is included in the navigation URL.
      window.location.assign(`/${locale}/projects/${encodeURIComponent(launch.buildProjectId)}?initialGeneration=${encodeURIComponent(launch.operationId)}`);
    } finally {setPlanning(false);}
  }

  return (
    <main className={`${styles.home} ${recentProjects?styles.withRecent:""}`}>
      <section className={styles.center} aria-labelledby="zb-home-heading">
        <div className={styles.intro}>
          <h1 id="zb-home-heading" className={styles.heading} aria-label="What will you build today?">
            What will you{" "}
            <span className={styles.wordWindow} aria-hidden="true">
              {HOME_ACTION_WORDS.map((word) => (
                <span key={word}>{word}</span>
              ))}
            </span>{" "}
            today?
          </h1>
        </div>
        <ZoeBuildPromptComposer
          variant="home"
          placeholder="Ask Zoé…"
          onPrompt={prompt}
        />
        {planning ? <div className={styles.status} role="status"><ZoeBuildSkeleton /><span>Creating your project…</span></div> : null}
      </section>
      {recentProjects}
    </main>
  );
}
