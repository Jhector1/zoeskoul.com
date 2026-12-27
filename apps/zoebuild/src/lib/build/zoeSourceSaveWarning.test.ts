import {test} from "vitest";
import assert from "node:assert/strict";
import {sourceWarningForCheckpoint,isSourceSaveWarning,describeSourceSaveWarning} from "./zoeSourceSaveWarning";
import {readZoeGenerationCommit} from "./zoeGenerationContinuation";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const draft:ZoeAgentCheckpointState={nextStep:1,phase:"verification-pending",stagedEdits:[{path:"src/routes/index.tsx",content:"export const title='hello';",create:false}],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0};
test("ordinary source can be saved without representing a successful build",()=>{
 const warning=sourceWarningForCheckpoint(draft);
 assert.deepEqual(warning,{code:"SOURCE_SAVED_UNVERIFIED",reason:"verification-not-run"});
 const receipt={baseVersion:0,sourceVersion:1,productionBuild:"not-run",sourceWarning:warning,chatReceiptStored:true};
 assert.equal(readZoeGenerationCommit(receipt)?.outcome,"saved-with-warnings");
 assert.equal(readZoeGenerationCommit({...receipt,productionBuild:"passed"}),null);
 assert.equal(readZoeGenerationCommit({...receipt,verification:{outcome:"verified"}}),null);
 assert.equal(readZoeGenerationCommit({...receipt,sourceWarning:undefined}),null);
 assert.equal(readZoeGenerationCommit({...receipt,sourceVersion:2}),null);
});
test("source-only warning does not relax special task or integrity requirements",()=>{
 for(const state of [{...draft,sourceScope:"standalone-draft" as const},{...draft,functionalVerification:true as const},{...draft,databaseSchemaBinding:"db"},{...draft,shopifyDiscoveryBinding:"store"},{...draft,observations:[{action:"media_integration",arguments:{},response:null}]}])assert.equal(sourceWarningForCheckpoint(state),null);
 assert.equal(sourceWarningForCheckpoint({...draft,verificationInterruption:{verificationId:"v",reason:"runner-response-mismatch",verifierState:"not-run",failureKind:"platform-contract"}}),null);
 assert.equal(sourceWarningForCheckpoint({...draft,verificationInterruption:{verificationId:"v",reason:"runner-timeout",verifierState:"not-run"}})?.reason,"runner-timeout");
 assert.equal(isSourceSaveWarning({code:"SOURCE_SAVED_UNVERIFIED",reason:"runner-passed"}),false);
 assert.equal(isSourceSaveWarning({code:"SOURCE_SAVED_UNVERIFIED",reason:"capacity",artifactSha256:"fake"}),false);
});

test("skipped checks use neutral copy; real verification interruptions retain warnings",()=>{
 const skipped=sourceWarningForCheckpoint(draft)!;
 assert.equal(describeSourceSaveWarning(1,skipped),"Version 1 saved successfully. Preview updates separately. Review it before publishing.");
 for(const reason of ["runner-build-rejected","runner-runtime-rejected","runner-timeout","runner-service-error"] as const){
  const message=describeSourceSaveWarning(2,{code:"SOURCE_SAVED_UNVERIFIED",reason});
  assert.match(message,/saved with warnings/);
  assert.ok(message.includes(reason));
 }
});
