import {expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {advanceStorageMeasurements} from "./managedBinaryResource";

const service=vi.hoisted(()=>({
  preview:vi.fn(),usage:vi.fn(),account:vi.fn(),publish:vi.fn(),read:vi.fn(),media:vi.fn(),
  pending:vi.fn(),snapshot:vi.fn(),stat:vi.fn(),report:vi.fn(),
}));
vi.mock("./controlOwnedPreviews",()=>({controlOwnedPreviews:service.preview}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({readOwnedStandaloneDatabaseUsage:service.usage}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({
  MANAGED_BINARY_RESOURCE:"build_managed_binary_bytes",managedBinaryIncludedBytes:()=>1n,
  storageDiagnostic:vi.fn(),storageReadIssue:()=>"transport",reconcileAccountStorage:service.account,
  reconcilePublishedStorage:service.publish,readNativeStorageReconciliationSnapshot:service.snapshot,
}));
vi.mock("@zoeskoul/platform-server/billing/nativeStorageReconciliation",()=>({inspectNativeStorageReconciliation:service.media}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPublishInventoryReader:()=>({stat:service.stat})}));
vi.mock("./managedBinaryUploadJournal",()=>({reconcilePendingUpload:service.pending}));
vi.mock("./managedBinaryR2Read",()=>({readManagedBinaryR2Object:service.read}));

it.each([true,false,undefined])("runs the same bounded traversal with dryRun=%s and isolates owner failures",async dryRun=>{
  vi.resetAllMocks();
  const owners=["owner_a","owner_b","owner_c","owner_d"].map(owner=>({owner,preview:true,supplemental:true}));
  const query=vi.fn().mockResolvedValueOnce(owners).mockResolvedValueOnce([]);
  const db={$queryRaw:query} as unknown as PrismaClient;
  service.preview.mockRejectedValueOnce(Error("offline")).mockResolvedValue({storageMeasured:true});
  service.usage.mockResolvedValue({state:"measured",bytes:"517",databaseCount:1});
  service.publish.mockImplementation(async(_db,owner,measure,options)=>{
    expect(options.dryRun).toBe(dryRun);
    if(owner==="owner_a")throw Error("offline");
    return measure(owner);
  });
  service.stat.mockResolvedValue(500n);
  service.media.mockResolvedValue({issues:{}});
  const config={dryRun,report:service.report};
  const cursor=await advanceStorageMeasurements(db,"",config);
  expect(cursor).toBe("owner_d");
  expect(await advanceStorageMeasurements(db,cursor,config)).toBe("");
  expect(query.mock.calls[1]?.slice(1)).toEqual(["owner_d"]);
  expect(service.account).toHaveBeenCalledTimes(dryRun?0:4);
  expect(service.preview).toHaveBeenLastCalledWith("owner_d",{action:"list"},dryRun);
  expect(service.publish).toHaveBeenCalledTimes(4);
  expect(service.stat).toHaveBeenLastCalledWith("owner_d",true);
  expect(service.snapshot).toHaveBeenLastCalledWith(db,"owner_d",true);
  expect(service.pending).toHaveBeenLastCalledWith(db,"owner_d",service.read,dryRun);
  expect(service.report).toHaveBeenCalledWith("preview-inaccessible");
  expect(service.report).toHaveBeenCalledWith("publication-unconfirmed");
});
