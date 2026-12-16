import {describe,it,expect} from "vitest";
import {PUBLICATION_PHASES,publicationPhaseSummary,readPublicationPhase} from "./publicationProgress";
describe("durable publication phase",()=>{
 it("round trips only the six known worker stages",()=>{for(const phase of PUBLICATION_PHASES)expect(readPublicationPhase(publicationPhaseSummary(phase))).toBe(phase);});
 it("never exposes arbitrary database summary or assumes a legacy stage",()=>{for(const value of [null,undefined,"Independent worker claimed publication","Hosted publication phase: SECRET","Hosted deployment committed",{},"Hosted publication phase: PRODUCTION_BUILD extra"])expect(readPublicationPhase(value)).toBeNull();});
});
