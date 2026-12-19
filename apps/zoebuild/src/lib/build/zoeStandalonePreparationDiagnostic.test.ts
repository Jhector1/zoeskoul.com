import {describe,expect,it,vi} from "vitest";
import {standaloneDependencyTransportRetry,standalonePreparationDiagnostic} from "./zoeStandalonePreparationDiagnostic";

describe("standalone candidate preparation diagnostics",()=>{
 it("identifies reviewed migration and dependency failure codes",()=>{
  expect(standalonePreparationDiagnostic(Error("APP_DATABASE_MIGRATION_SOURCE_DENIED"))).toEqual({code:"APP_DATABASE_MIGRATION_SOURCE_DENIED"});
  const wrapper=Object.assign(Error("private"),{code:"BUILD_DEPENDENCY_LOCK_EXECUTION_FAILED"});
  const cause=Object.assign(Error("secret connection detail"),{status:503});
  expect(standalonePreparationDiagnostic(wrapper,cause)).toEqual({code:"BUILD_DEPENDENCY_LOCK_EXECUTION_FAILED",status:503});
 });
 it("never reports raw message, arbitrary code, path, or status",()=>{
  expect(standalonePreparationDiagnostic(Object.assign(Error("postgres://private"),{code:"secret",status:999}))).toEqual({code:"UNCLASSIFIED"});
 });
 it("recognizes only the exact dependency transport boundary and delegates other decisions",()=>{
  const classify=vi.fn(()=>null);
  expect(standaloneDependencyTransportRetry(Error("Runner fetch failed for /build/jobs/dependency-lock-bootstrap"),classify)).toBe("recoverable-infrastructure");
  expect(classify).not.toHaveBeenCalled();
  expect(standaloneDependencyTransportRetry(Error("Runner fetch failed for /build/jobs/development-migration"),classify)).toBeNull();
  expect(classify).toHaveBeenCalledOnce();
 });
});
