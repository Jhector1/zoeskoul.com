/** Explicit local acceptance against a restored project. This does not
 * authorize preview, modify the inventory or test a mutable current head. */
import {it, expect} from "vitest";
import {inspectProjectCompatibility} from "@zoeskoul/build-preparation";
import {publicResourceEvidence} from "@zoeskoul/build-executor-contracts";
import {createVerifiedManagedBinaryReader} from "./managedBinaryRevision";
import {projectEditorReferenceWorkspace} from "./projectEditorReferenceWorkspace";

it.skipIf(process.env.ZOEBUILD_INSPECT_IMPORTED_MEDIA!=="1")(
  "checks every managed public media object on one exact local revision",
  async()=>{
    const scope={ownerId:process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID??"",buildProjectId:process.env.ZOEBUILD_INSPECT_PROJECT??""};
    const sourceVersion=Number(process.env.ZOEBUILD_INSPECT_REVISION);
    if(!scope.ownerId||!scope.buildProjectId||!Number.isSafeInteger(sourceVersion)||sourceVersion<1)
      throw Error("EXACT_REVISION_REQUIRED");
    const {requireLocalMediaOptimizationDatabase}=await import("./mediaOptimizationAcceptanceGuard.test-support");
    const {prisma}=await import("@zoeskoul/platform-server/prisma");
    try{
      await requireLocalMediaOptimizationDatabase(scope.ownerId);
      const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
      const record=await createPrismaManagedBinaryPort(prisma).readOwnedRevision({scope,sourceVersion});
      if(!record)throw Error("REVISION_UNAVAILABLE");
      const editor=projectEditorReferenceWorkspace({scope,sourceVersion,record});
      const inspection=inspectProjectCompatibility(editor.workspace,sourceVersion,"tanstack-start-v1",editor.references);
      const unconfirmed=inspection.diagnostics.filter(d=>d.code==="MEDIA_REFERENCE_UNCONFIRMED"&&d.detail)
        .map(d=>publicResourceEvidence(d.detail!));
      console.info({sourceVersion,kind:record.kind,media:inspection.media,unconfirmed});
      if(record.kind!=="managed")throw Error("NO_MANAGED_REVISION");
      const {readManagedBinaryR2Object}=await import("./managedBinaryR2Read");
      const read=createVerifiedManagedBinaryReader({scope,sourceVersion,revision:record.revision,readObject:readManagedBinaryR2Object});
      let verified=0,failed=0;
      for(const binding of record.revision.bindings){
        if(!binding.path.startsWith("public/media/"))continue;
        const resource=publicResourceEvidence(binding.path.slice("public/".length));
        try{
          await read(binding.nodeId);
          verified++;
          console.info({...resource,sourceVersion,mime:binding.mimeType,bytes:binding.byteLength,sha256:binding.sha256,verified:true});
        }catch{
          failed++;
          console.info({...resource,sourceVersion,verified:false});
        }
      }
      console.info({verified,failed,sourceVersion});
      expect(failed).toBe(0);
      expect(verified).toBeGreaterThan(0);
    }finally{await prisma.$disconnect();}
  },300_000,
);
