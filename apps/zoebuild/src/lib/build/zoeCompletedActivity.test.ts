import {expect,it} from "vitest";
import {groupCompletedActivity} from "./zoeChatHistoryClient";
import type {ZoeChatTurn} from "./zoeChatTurns";
const step={kind:"step",state:"completed",stage:"model",executionId:"a",startedAt:0,elapsedMs:200} as const;
const row:ZoeChatTurn={role:"assistant",text:"",savedVersion:2,clientTurnId:"row",activity:step};
it("keeps failures, progress, receipts, updates and turn boundaries visible",()=>{
  for(const boundary of [
    {...row,role:"user" as const,activity:undefined},
    {...row,savedVersion:3},
    {...row,activity:{...step,executionId:"b"}},
    {...row,activity:{...step,publicUpdate:"Changes saved"}},
    {...row,activity:{...step,stage:"image" as const}},
    {...row,activity:{...step,state:"failed" as const}},
    {...row,activity:{...step,state:"running" as const}},
  ]){
    expect([...groupCompletedActivity([row,row,boundary,row,row])]).toEqual([[0,[0,1]],[1,null],[3,[3,4]],[4,null]]);
  }
});
