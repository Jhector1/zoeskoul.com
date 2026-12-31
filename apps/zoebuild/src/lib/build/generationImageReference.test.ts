import {afterEach,it,expect,vi} from "vitest";
import {buildMediaObjectKey,parseBuildMediaAsset} from "@zoeskoul/build-application";
import {checkGrant} from "@zoeskoul/storage-client/protocol";
import {generationImageReference} from "./generationImageReference";
vi.mock("server-only",()=>({}));
afterEach(()=>vi.unstubAllEnvs());

it("delegates only an authorized catalog image without a redundant object read",async()=>{
  const key="a".repeat(64);
  vi.stubEnv("ZOESTORAGE_INTERNAL_URL","http://zoestorage:8078");
  vi.stubEnv("ZOESTORAGE_BUILD_SECRET",key);
  const scope={ownerId:"owner_test",buildProjectId:"project_test"};
  const id="asset_"+"b".repeat(32),sha256="c".repeat(64);
  const asset=parseBuildMediaAsset({scope,id,sha256,objectKey:buildMediaObjectKey(scope,id,sha256),
    kind:"image",origin:"uploaded",visibility:"private",state:"ready",mimeType:"image/png",
    byteLength:124,width:2,height:2,durationMs:null,altText:null,providerId:null,modelId:null},scope);
  const input={actorUserId:scope.ownerId,assetId:id,buildProjectId:scope.buildProjectId,
    ownership:{getActiveProjectOwnerId:vi.fn().mockResolvedValue(scope.ownerId)},
    catalog:{find:vi.fn().mockResolvedValue(asset),reserve:vi.fn(),commit:vi.fn()},
    store:{read:vi.fn(),putIfAbsent:vi.fn()}};
  const result=await generationImageReference(input,"video-job","video");
  expect(checkGrant(result.grant!,key)).toBe(true);
  expect(result.grant?.image).toMatchObject({...scope,assetId:id,jobId:"video-job",sha256});
  expect(result.reference).toBeUndefined();
  await expect(generationImageReference({...input,actorUserId:"another_owner"},"other-job","video")).rejects.toThrow();
  expect(input.store.read).not.toHaveBeenCalled();
  expect(input.catalog.find).toHaveBeenCalledTimes(1);
});
