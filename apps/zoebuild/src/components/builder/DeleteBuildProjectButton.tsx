"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function DeleteBuildProjectButton(props: {
  buildProjectId: string; title: string;
  variant?: "menu";
  disabled?:boolean;
  returnPath?:string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (busy || props.disabled) return;
    const answer = window.prompt(
      `Permanently delete ${props.title}? This removes project source, revisions, previews recorded in the database, and local store data. Type the exact project name to confirm. Published URLs will stop working. Projects with payment orders, active work or external resources require separate cleanup.`,
    );
    if (answer === null) return;
    if (answer !== props.title) {
      setError("Project name did not match. Nothing was deleted.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response=await fetch(`/api/build/projects/${encodeURIComponent(props.buildProjectId)}`,{
        method: "DELETE", credentials:"same-origin",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({confirmTitle:answer}),
      });
      const result=await response.json() as {ok?:boolean;state?:string;message?:string};
      if(!response.ok||!result.ok||result.state!=="retiring")throw new Error(result.message??"This project could not be queued for deletion.");
      // The command is durable. No browser polling or second DELETE owns cleanup.
      if(props.returnPath)router.replace(props.returnPath);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Project deletion failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={props.variant === "menu" ? "zb-project-delete-menu" : "mt-3 flex items-center justify-between gap-2"}>
      <button type="button" disabled={busy||props.disabled} onClick={() => void remove()}
        className={props.variant === "menu" ? "zb-project-delete-menu-button" : "rounded-md border border-red-400/50 px-3 py-1.5 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50"}>
        {busy ? "Requesting deletion…" : "Delete project"}
      </button>
      {error ? <span role="alert" className="block px-2 py-1 text-xs text-red-700 dark:text-red-300">{error}</span> : null}
    </div>
  );
}
