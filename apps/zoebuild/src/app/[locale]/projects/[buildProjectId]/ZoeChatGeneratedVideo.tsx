"use client";
import {useEffect,useRef,useState} from "react";
import {readOrAdvanceZoeVideo,ZoeVideoStatusPaused} from "@/lib/build/zoeChatVideoGeneration";
import {videoImportMessage} from "@/lib/build/zoeVideoImportStage";
import {videoFailureMessage} from "@/lib/build/zoeVideoFailure";
import type {VideoReceipt} from "@/lib/build/zoeVideoTransport";
import {privateMediaPath} from "@/components/builder/projectMediaClient";
import ProjectVideoPreview from "@/components/builder/ProjectVideoPreview";
import styles from "./ZoeChatGeneratedImage.module.css";

/** Status is read from the durable job, not inferred from chat text. Mounting
 * can only read/advance an existing job, never issue a paid generation. */
export default function ZoeChatGeneratedVideo({projectId,jobId}:{projectId:string;jobId:string}){
  const [job,setJob]=useState<VideoReceipt|null>(null);
  const [notice,setNotice]=useState<string|null>(null);
  const [retry,setRetry]=useState(0);
  const [failed,setFailed]=useState(false);
  const [opened,setOpened]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const inline=useRef<HTMLVideoElement>(null);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let checks=0;
    let misses=0;
    let advance=false;
    let progressTimer:ReturnType<typeof setTimeout>|undefined;
    setNotice(null);
    const schedule=(ms:number)=>{timer=setTimeout(()=>void check(),ms);};
    async function check(){
      if(controller.signal.aborted)return;
      if(++checks>120){setNotice("Status checks paused. Check again to resume this job.");return;}
      try{
        // Read actual persisted stages while the existing poll/import POST is in flight.
        let finished=false;
        async function progress(){
          if(finished||controller.signal.aborted)return;
          try{
            const status=await readOrAdvanceZoeVideo({projectId,jobId,advance:false,signal:controller.signal});
            if(!finished&&!controller.signal.aborted)setJob(status);
          }catch(error){
            // Stop auxiliary reads on denial; the in-flight main poll owns its outcome.
            if(error instanceof ZoeVideoStatusPaused)return;
          }
          if(!finished&&!controller.signal.aborted)progressTimer=setTimeout(()=>void progress(),3000);
        }
        if(advance)progressTimer=setTimeout(()=>void progress(),1000);
        const result=await readOrAdvanceZoeVideo({projectId,jobId,advance,signal:controller.signal}).finally(()=>{
          finished=true;if(progressTimer!==undefined)clearTimeout(progressTimer);
        });
        if(controller.signal.aborted)return;
        setJob(result);setNotice(null);misses=0;
        if(result.state==="pending"||result.state==="dispatching"){
          advance=result.state==="pending";schedule(15000);
        }
      }catch(error){
        if(controller.signal.aborted)return;
        advance=false;
        if(error instanceof ZoeVideoStatusPaused){setNotice(error.message);return;}
        if(++misses<3){schedule(30000);return;}
        setNotice("Video status is unavailable. Check again to recover the same job; no new generation will be started.");
      }
    }
    // Give the original dispatch time to claim the durable row.
    schedule(retry?0:1500);
    return ()=>{controller.abort();if(timer!==undefined)clearTimeout(timer);if(progressTimer!==undefined)clearTimeout(progressTimer);};
  },[projectId,jobId,retry]);
  const path=job?.state==="completed"&&job.assetId?privateMediaPath(projectId,job.assetId):null;
  if(!path)return <div className={styles.container}>
    <p role="status">{notice??(job?.state==="failed"?`${videoFailureMessage(job.failureCode)} No website change was made. No automatic paid retry was sent.`:job?.videoImportStage&&(job.state==="pending"||job.state==="uncertain")?videoImportMessage(job.videoImportStage,job.state):job?.state==="uncertain"?"Video outcome is uncertain. No automatic paid retry was sent.":job?.state==="dispatching"?"Waiting for provider acceptance…":job?.state==="pending"?"Generating video…":"Checking video request…")}</p>
    {job?.state==="failed"&&!notice?<p>To try again, submit a new video request in chat when you have sufficient credits and video generation is available.</p>:null}
    {notice?<button type="button" onClick={()=>setRetry(n=>n+1)}>Check again</button>:null}
  </div>;
  return <div className={styles.container}>
    {failed?<p role="status">Video playback unavailable. <button type="button" onClick={()=>setFailed(false)}>Retry playback</button></p>:
      <ProjectVideoPreview src={path} videoRef={inline} style={{width:"100%",maxHeight:340,borderRadius:12}} onFailure={()=>setFailed(true)}/>}
    <div style={{display:"flex",gap:12,alignItems:"center"}}><a href={path} download={`generated-${jobId}.mp4`}>Download</a>
      <button type="button" onClick={()=>{inline.current?.pause();if(dialog.current&&!dialog.current.open){dialog.current.showModal();setOpened(true);}}}>Expand video</button></div>
    <dialog ref={dialog} className={styles.dialog} aria-label="Generated video viewer" onClose={()=>setOpened(false)} onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close();}}>
      <div className={styles.viewer}><div className={styles.toolbar}><span>Generated video</span><a href={path} download={`generated-${jobId}.mp4`}>Download</a><button type="button" onClick={()=>dialog.current?.close()} aria-label="Close video viewer">×</button></div>
      {opened?<ProjectVideoPreview src={path} className={styles.fullImage}/>:null}</div>
    </dialog>
  </div>;
}
