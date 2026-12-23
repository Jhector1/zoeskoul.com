import { describe, expect, it, vi } from "vitest";
import type { BuildProjectMetadataRecord, BuildProjectReadPort } from "./index";
import {
  BuildAccessError,
  getBuildProjectCommand,
  listBuildProjectsCommand,
} from "./index";

function reader(): BuildProjectReadPort {
  return {
    listOwnedBuildProjects: vi.fn(async () => []),
    getOwnedBuildProject: vi.fn(async () => null),
  };
}

describe("ZoeBuild read commands", () => {
  it("passes only the authenticated owner id into list persistence", async () => {
    const store = reader();

    await expect(
      listBuildProjectsCommand({
        access: { userId: " user_1 ", entitlements: [] },
        reader: store,
      }),
    ).resolves.toEqual([]);

    expect(store.listOwnedBuildProjects).toHaveBeenCalledWith("user_1");
  });

  it("fails closed before persistence for an unauthenticated actor", async () => {
    const store = reader();

    await expect(
      listBuildProjectsCommand({
        access: { userId: null, entitlements: [] },
        reader: store,
      }),
    ).rejects.toBeInstanceOf(BuildAccessError);

    expect(store.listOwnedBuildProjects).not.toHaveBeenCalled();
  });

  it("keeps missing or foreign detail indistinguishable as null", async () => {
    const store = reader();

    await expect(
      getBuildProjectCommand({
        access: { userId: "user_2", entitlements: [] },
        buildProjectId: "build_missing",
        reader: store,
      }),
    ).resolves.toBeNull();

    expect(store.getOwnedBuildProject).toHaveBeenCalledWith(
      "user_2",
      "build_missing",
    );
  });
});

it("uses the same authenticated command for an explicitly typed metadata reader",async()=>{
  const metadata:BuildProjectMetadataRecord={buildProjectId:"project-1",codeProjectId:"code-1",title:"Site",description:null,status:"draft",stackId:null,sourceVersion:4,language:"web",updatedAt:new Date(0).toISOString(),entryPath:null,activePath:null,specification:null};
  const port:BuildProjectReadPort<BuildProjectMetadataRecord>={listOwnedBuildProjects:async()=>[],getOwnedBuildProject:vi.fn(async()=>metadata)};
  const result=await getBuildProjectCommand({access:{userId:" owner-1 ",entitlements:[]},buildProjectId:" project-1 ",reader:port});
  expect(result).toEqual(metadata);expect(result).not.toHaveProperty("workspace");
  expect(port.getOwnedBuildProject).toHaveBeenCalledWith("owner-1","project-1");
});
