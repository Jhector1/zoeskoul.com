import {describe,it,expect} from "vitest";
import {PUBLICATION_PHASES,publicationStageProgress,publicationPhaseSummary,readPublicationPhase,parsePublicationRetry,schedulePublicationRetry,PUBLICATION_RETRY_DELAYS_MS} from "./publicationProgress";
describe("durable publication phase",()=>{
 it("reserves 100 percent for a confirmed publication",()=>{
  expect(publicationStageProgress(null)).toBe(5);
  expect(PUBLICATION_PHASES.map(publicationStageProgress)).toEqual([15,30,45,60,75,90]);
 });
 it("round trips only the six known worker stages",()=>{for(const phase of PUBLICATION_PHASES)expect(readPublicationPhase(publicationPhaseSummary(phase))).toBe(phase);});
 it("never exposes arbitrary database summary or assumes a legacy stage",()=>{for(const value of [null,undefined,"Independent worker claimed publication","Hosted publication phase: SECRET","Hosted deployment committed",{},"Hosted publication phase: PRODUCTION_BUILD extra"])expect(readPublicationPhase(value)).toBeNull();});
});

it("schedules at most five durable retries with monotone bounded delays",()=>{
 const now=10000;
 for(let count=0;count<5;count++){
  const pending=schedulePublicationRetry(count?{count}:undefined,now)!;
  expect(pending.notBeforeMs).toBe(now+PUBLICATION_RETRY_DELAYS_MS[count]!);
  expect(parsePublicationRetry(pending)).toEqual(pending);
  expect(schedulePublicationRetry(pending,now)).toBeNull();
 }
 expect(schedulePublicationRetry({count:5},now)).toBeNull();
 expect(parsePublicationRetry({count:6})).toBeNull();
 expect(parsePublicationRetry({count:0,notBeforeMs:10,deadlineMs:11})).toBeNull();
});
