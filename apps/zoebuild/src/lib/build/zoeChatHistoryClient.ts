import type { ZoeChatTurn } from "./zoeChatTurns";
import { parseZoeChatSubmission } from "./zoeChatHistoryContract";
import {canAdvanceZoeWorkerProgress,canCompleteZoeChatActivity,decodeZoeChatActivityRow,ZOE_AGENT_ACTIVITY_ACTION_LABELS} from "./zoeChatActivity";

/** Browser-side decode, never used as authorization; the server owns access. */
export function readZoeChatHistoryPayload(value: unknown): ZoeChatTurn[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (data.ok !== true || !Array.isArray(data.messages) || data.messages.length > 120) return null;
  const turns: ZoeChatTurn[] = [];
  const ids = new Set<string>();
  for (const raw of data.messages) {
    const turn = parseZoeChatSubmission(raw);
    if (!turn || ids.has(turn.clientTurnId)) return null;
    ids.add(turn.clientTurnId);
    turns.push({role:turn.role,text:turn.text,clientTurnId:turn.clientTurnId});
  }
  return turns;
}

export function mergeZoeChatHistory(restored: readonly ZoeChatTurn[], local: readonly ZoeChatTurn[]) {
  const ids = new Set(restored.map(turn => turn.clientTurnId));
  return [...restored, ...local.filter(turn => !turn.clientTurnId || !ids.has(turn.clientTurnId))];
}

/** Current context can include older conversational turns outside the activity-rich display page.
 * Only truly pending local writes may be appended to the server timeline. */
export function mergeZoeChatSnapshot(timeline:readonly ZoeChatTurn[],restored:readonly ZoeChatTurn[],local:readonly ZoeChatTurn[]){
  const restoredIds=new Set(restored.map(turn=>turn.clientTurnId));
  return mergeZoeChatHistory(timeline,local.filter(turn=>!turn.activity&&!restoredIds.has(turn.clientTurnId)));
}
/** Selected history display; internal CAS revisions must not widen the bound. */
export function readZoeChatTimelinePayload(value: unknown, savedVersionLimit: number): ZoeChatTurn[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (data.ok !== true || !Array.isArray(data.timeline) || data.timeline.length > 120) return null;
  const result: ZoeChatTurn[] = [];
  const ids = new Set<string>();
  for (const raw of data.timeline) {
    const activity=decodeZoeChatActivityRow(raw);
    if(activity){
      if(activity.savedVersion>savedVersionLimit||ids.has(activity.clientTurnId))return null;
      ids.add(activity.clientTurnId);result.push(activity);continue;
    }
    const turn = parseZoeChatSubmission(raw);
    if (!turn || ids.has(turn.clientTurnId)) return null;
    const savedVersion = (raw as Record<string, unknown>).savedVersion;
    if (typeof savedVersion !== "number" || !Number.isSafeInteger(savedVersion) ||
        savedVersion < 0 || savedVersion > savedVersionLimit) return null;
    ids.add(turn.clientTurnId);
    result.push({...turn,savedVersion});
  }
  return result;
}

export type ZoeChatTimelinePage=Readonly<{rows:readonly ZoeChatTurn[];hasOlder:boolean}>;

/** Preserve a completed, immutable step if a slower read captured it running.
 * Other rows use the incoming authoritative value. Exact identity is required. */
export function preferCompletedZoeChatStep(incoming:ZoeChatTurn,known:ZoeChatTurn|undefined):ZoeChatTurn {
  return known&&incoming.clientTurnId===known.clientTurnId&&incoming.savedVersion===known.savedVersion&&
    incoming.activity&&known.activity&&(canCompleteZoeChatActivity(incoming.activity,known.activity)||canAdvanceZoeWorkerProgress(incoming.activity,known.activity))?known:incoming;
}

/** Caller must bind both pages to the same project, version tokens and scope epoch.
 * Only a contiguous overlap proves the prefix is still connected to the new tail.
 * A disjoint read resets to the latest page; older rows remain paginable on server. */
export function reconcileZoeChatTimelinePage(previous:ZoeChatTimelinePage|null,incoming:ZoeChatTimelinePage):ZoeChatTimelinePage {
  if(!previous||!incoming.rows.length)return incoming;
  const first=incoming.rows[0]?.clientTurnId;
  const index=first?previous.rows.findIndex(row=>row.clientTurnId===first):-1;
  if(index<0)return incoming;
  const oldTail=previous.rows.slice(index);
  if(!oldTail.every((row,i)=>row.clientTurnId&&row.clientTurnId===incoming.rows[i]?.clientTurnId&&row.savedVersion===incoming.rows[i]?.savedVersion))return incoming;
  const rows=[...previous.rows.slice(0,index),...incoming.rows.map((row,i)=>preferCompletedZoeChatStep(row,oldTail[i]))];
  return {rows,hasOlder:previous.hasOlder};
}

/** Group only consecutive completed image operations whose server-owned receipt
 * explicitly references the exact step row. Never move an image past commentary,
 * a user turn, a failed/running step, another execution, or a revision boundary. */
export function groupZoeChatImageRows(rows:readonly ZoeChatTurn[]):Map<number,readonly number[]|null>{
  const groups=new Map<number,readonly number[]|null>();
  function pairAt(index:number){
    const step=rows[index],image=rows[index+1];
    if(!step?.clientTurnId||step.savedVersion===undefined||step.activity?.kind!=="step"||step.activity.stage!=="image"||step.activity.state!=="completed"||
      !image?.clientTurnId||image.savedVersion!==step.savedVersion||image.activity?.kind!=="image"||image.activity.stepId!==step.clientTurnId)return null;
    return {executionId:step.activity.executionId,version:step.savedVersion};
  }
  for(let i=0;i<rows.length;){
    const first=pairAt(i);
    if(!first){i++;continue;}
    const pairs=[i];let j=i+2;
    while(j<rows.length){const next=pairAt(j);if(!next||next.executionId!==first.executionId||next.version!==first.version)break;pairs.push(j);j+=2;}
    if(pairs.length>1){groups.set(i,pairs);for(let k=i+1;k<j;k++)groups.set(k,null);}
    i=j;
  }
  return groups;
}

/** Compact repeated internal request timings without rewriting stored history.
 * Never combine different outcomes, or cross commentary, running steps, images, turns or revisions. */
export function groupZoeChatModelRows(rows:readonly ZoeChatTurn[]):Map<number,{elapsedMs:number;count:number}|null>{
  const groups=new Map<number,{elapsedMs:number;count:number}|null>();
  function at(index:number){
    const row=rows[index],activity=row?.activity;
    if(!row?.clientTurnId||row.savedVersion===undefined||activity?.kind!=="step"||activity.stage!=="model"||activity.state==="running"||activity.publicUpdate)return null;
    return {executionId:activity.executionId,version:row.savedVersion,elapsedMs:activity.elapsedMs,
      state:activity.state,label:activity.action?ZOE_AGENT_ACTIVITY_ACTION_LABELS[activity.action]:null};
  }
  for(let i=0;i<rows.length;){
    const first=at(i);if(!first){i++;continue;}
    let j=i+1,elapsedMs=first.elapsedMs;
    while(j<rows.length){const next=at(j);if(!next||next.executionId!==first.executionId||next.version!==first.version||next.state!==first.state||next.label!==first.label||!Number.isSafeInteger(elapsedMs+next.elapsedMs))break;elapsedMs+=next.elapsedMs;j++;}
    if(j-i>1){groups.set(i,{elapsedMs,count:j-i});for(let k=i+1;k<j;k++)groups.set(k,null);}
    i=j;
  }
  return groups;
}

/** Collapse only adjacent successful work. Keep progress, user-facing updates,
 * failures, generated media and revision boundaries in the transcript. */
export function groupCompletedActivity(rows:readonly ZoeChatTurn[]){
  const groups=new Map<number,number[]|null>();
  let start=-1;
  let previous:string|undefined;
  for(const [index,row] of rows.entries()){
    const a=row.activity;
    const eligible=row.role==="assistant"&&row.clientTurnId&&row.savedVersion!==undefined&&
      ((a?.kind==="step"&&a.stage!=="image"&&a.state==="completed"&&!a.publicUpdate&&
        !a.checks?.some(check=>!check.endsWith("-passed")))||
       (a?.kind==="browser"&&a.step.state==="completed"));
    if(!eligible){start=-1;continue;}
    if(start<0||previous!==a.executionId||rows[start]?.savedVersion!==row.savedVersion){
      start=index;
      previous=a.executionId;
      continue;
    }
    const group=groups.get(start)??[start];
    group.push(index);
    groups.set(start,group);
    groups.set(index,null);
  }
  return groups;
}
