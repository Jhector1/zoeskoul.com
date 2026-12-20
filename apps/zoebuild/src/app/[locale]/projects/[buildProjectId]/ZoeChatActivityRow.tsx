"use client";
import {Fragment,useEffect,useState} from "react";
import {ZOE_WORKER_STAGE_LABELS,ZOE_VERIFICATION_ACTIVITY_LABELS,ZOE_AGENT_ACTIVITY_ACTION_LABELS,type ZoeChatActivity} from "@/lib/build/zoeChatActivity";
import {publicZoeActivityText} from "@/lib/build/zoePublicActivityText";
import {privateMediaPath} from "@/components/builder/projectMediaClient";
import MathMarkdown from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown";
import messageStyles from "./ZoeAssistantMessage.module.css";
import ZoeChatGeneratedImage from "./ZoeChatGeneratedImage";
import activityStyles from "./ZoeActivityText.module.css";
import ZoeActivityIcon from "./ZoeActivityGlyph";
import {zoeActivityIcon,zoeVerificationEvidenceIcon} from "./zoeActivityIcon";

export default function ZoeChatActivityRow({activity,projectId,active,modelGroup}:Readonly<{activity:ZoeChatActivity;projectId:string;active:boolean;modelGroup?:{elapsedMs:number;count:number}}>) {
  const [now,setNow]=useState(0);
  const running=activity.kind==="step"&&activity.state==="running"&&active;
  useEffect(()=>{
    if(!running)return;
    setNow(Date.now());const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>window.clearInterval(timer);
  },[running]);
  if(activity.kind==="image")return <ZoeChatGeneratedImage previewPath={privateMediaPath(projectId,activity.assetId)}/>;
  if(activity.kind==="commentary"){const text=publicZoeActivityText(activity.text);return text?<div className={`${activityStyles.historyCommentary} ${activityStyles.iconRow}`}><ZoeActivityIcon name={zoeActivityIcon(activity)}/><div className={activityStyles.iconContent}><MathMarkdown content={text} className={messageStyles.markdown} allowImages={false}/></div></div>:null;}
  if(activity.kind==="browser"){
    const {step}=activity;
    const label=({navigate:"Navigating to application page",click:"Clicking a browser control",fill:"Filling a form field",select:"Selecting a form option","assert-route":"Checking the current page","assert-role":"Inspecting a page control","assert-text":"Checking visible text","assert-value":"Checking a field value",snapshot:"Inspecting the current page",screenshot:"Capturing a screenshot",reload:"Reloading application",close:"Closing debugging browser",press:"Using keyboard controls",resize:"Checking responsive layout",scroll:"Scrolling the page",wait:"Waiting for application readiness"} as const)[step.operation];
    const status=step.state==="running"?(active?"Running":"Completion not recorded"):step.state==="completed"?"Completed":"Failed";
    return <div className={`${activityStyles.historyStep} ${activityStyles.iconRow}`}><ZoeActivityIcon name={zoeActivityIcon(activity)}/><div className={activityStyles.iconContent}><span className={step.state==="running"&&active?activityStyles.shimmer:undefined}>{label}{step.state==="completed"?"":` · ${status}`}</span></div>{step.state!=="running"?<ZoeActivityIcon name={step.state==="completed"?"success":"warning"}/>:null}</div>;
  }
  const label=activity.state==="running"&&activity.workerProgress?ZOE_WORKER_STAGE_LABELS[activity.workerProgress.stage]:activity.stage==="web-search"?(activity.state==="completed"?"Web search completed":activity.state==="running"&&active?"Searching the web…":"Web search"):activity.stage==="source-read"?(activity.state==="completed"?"Source check completed":activity.state==="running"&&active?"Reading sources…":"Source check"):activity.stage==="model"?(activity.state==="completed"&&activity.action?ZOE_AGENT_ACTIVITY_ACTION_LABELS[activity.action]:"Thinking…"):activity.stage==="image"?"Image preparation":"Application verification";
  const duration=activity.state==="running"?Math.max(0,(now||activity.startedAt)-activity.startedAt):modelGroup?.elapsedMs??activity.elapsedMs;
  const seconds=Math.round(duration/1000);
  const display=activity.stage==="model"&&activity.state==="rejected"?`Adjusting input · model not called${modelGroup && modelGroup.count>1?` (${modelGroup.count} attempts)`:""}`:
    activity.stage==="model"&&activity.state==="failed"?`AI request interrupted · ${seconds}s`:
    activity.stage==="model"&&activity.state==="completed"&&!activity.action?`Worked for ${seconds}s`:
    activity.state==="running"?(active?`${label} · ${seconds}s`:`${label} · completion not recorded`):
    `${label} · ${seconds}s${activity.state==="failed"?" · ended with an error":activity.state==="rejected"?" · not completed":""}`;
  const publicUpdate=activity.stage==="model"&&activity.state==="completed"?publicZoeActivityText(activity.publicUpdate,400):undefined;
  return <Fragment>
    {publicUpdate?<div className={`${activityStyles.historyCommentary} ${activityStyles.iconRow}`}><ZoeActivityIcon name={zoeActivityIcon(activity)}/><div className={activityStyles.iconContent}><MathMarkdown content={publicUpdate} className={messageStyles.markdown} allowImages={false}/></div></div>:null}
    <div className={`${activityStyles.historyStep} ${activityStyles.iconRow}${running?` ${activityStyles.runningIcon}`:""}`}>
    <ZoeActivityIcon name={zoeActivityIcon(activity)}/><div className={activityStyles.iconContent}>
    <div className={running?activityStyles.shimmer:undefined} title={activity.stage==="model"?`${modelGroup?.count??1} recorded model operation${(modelGroup?.count??1)>1?"s":""}; time is operation duration, not tool execution or verification.`:undefined}>{display}</div>
    {activity.state!=="running"&&activity.stage==="verification"&&activity.checks?.length?<details className={activityStyles.evidenceDisclosure}><summary>Verification details</summary><ul className={activityStyles.historyEvidence}>
      {activity.checks.map(check=><li key={check} className={activityStyles.iconRow}><ZoeActivityIcon name={zoeVerificationEvidenceIcon(check)}/><span>{ZOE_VERIFICATION_ACTIVITY_LABELS[check]}</span></li>)}
    </ul></details>:null}
  </div></div></Fragment>;
}
