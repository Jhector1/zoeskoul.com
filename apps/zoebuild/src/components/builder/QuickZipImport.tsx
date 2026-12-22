"use client";

import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {useRef,useState} from "react";
import {useRouter} from "next/navigation";

export default function QuickZipImport({locale}:{locale:string}) {
  const router=useRouter(), input=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  async function upload(file:File) {
    setBusy(true);setError("");
    try {
      if(file.size>ZOEBUILD_PROJECT_LIMITS.maxZipBytes)throw Error(`ZIP must be at most ${Math.round(ZOEBUILD_PROJECT_LIMITS.maxZipBytes/1024/1024)} MiB.`);
      const result=await fetch("/api/build/projects/import",{method:"POST",headers:{"Content-Type":"application/zip"},body:file});
      const data=await result.json();
      if(!result.ok||typeof data.buildProjectId!=="string")throw Error(data.message||"Import failed.");
      router.push("/"+locale+"/projects/"+encodeURIComponent(data.buildProjectId));
    }catch(e){setError(e instanceof Error?e.message:"Import failed.");}
    finally{setBusy(false);if(input.current)input.current.value="";}
  }
  return <div>
    <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={e=>{const file=e.target.files?.[0];if(file&&!busy)void upload(file);}}/>
    <button type="button" className="zb-create-project-trigger" disabled={busy} onClick={()=>input.current?.click()} title="Import TanStack source, images, audio and video (ZIP, 128 MiB maximum)">{busy?"Importing and syncing media…":"Import ZIP"}</button>
    {error&&<p role="alert">{error}</p>}
  </div>;
}
