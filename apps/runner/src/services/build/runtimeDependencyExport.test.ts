import {describe,expect,it} from "vitest";
import {authorizeDependencyExport,mintDependencyExportTicket,parseDependencyExportScope} from "./runtimeDependencyExport.js";

const receipt={
  format:"zoebuild-dependency-tree-v1" as const,
  layerKey:"a".repeat(64),runtimeImageId:`sha256:${"b".repeat(64)}`,
  packageSha256:"c".repeat(64),lockSha256:"d".repeat(64),
  snapshotSha256:"e".repeat(64),artifactSha256:"f".repeat(64),
  treeSha256:"1".repeat(64),treeBytes:12,treeEntries:2,
};
const owner=`u:${"2".repeat(64)}`;
const secret="fixture-secret";

describe("runtime dependency export authority",()=>{
  it("keeps saved and published dependency export scopes positive-version-only",()=>{
    expect(()=>parseDependencyExportScope({buildProjectId:"project-fixture",sourceVersion:0,receipt})).toThrow("RUNTIME_DEPENDENCY_EXPORT_DENIED");
    expect(()=>parseDependencyExportScope({buildProjectId:"project-fixture",sourceVersion:-1,receipt})).toThrow("RUNTIME_DEPENDENCY_EXPORT_DENIED");
  });

  it("round-trips an exact positive saved revision and rejects version substitution",()=>{
    const scope={buildProjectId:"project-fixture",sourceVersion:1,receipt};
    const ticket=mintDependencyExportTicket(owner,scope,secret,1_000);
    expect(authorizeDependencyExport(owner,{scope,ticket},secret,1_001)).toEqual(scope);
    expect(()=>authorizeDependencyExport(owner,{scope:{...scope,sourceVersion:2},ticket},secret,1_001)).toThrow("RUNTIME_DEPENDENCY_EXPORT_DENIED");
  });
});
