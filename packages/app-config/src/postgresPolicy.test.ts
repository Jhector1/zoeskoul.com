import { describe, expect, it } from "vitest";
import { isPlatformPostgresVersion, platformPostgres, targetPostgresMajor } from "./postgresPolicy";

describe("canonical PostgreSQL transition policy", () => {
  it("keeps the desired engine separate from the activated platform identity", () => {
    expect(targetPostgresMajor).toBe(18);
    expect(platformPostgres).toMatchObject({ major: 17, host: "zoeskoul-postgres17", hostPort: "zoeskoul-postgres17:5432" });
    expect(Object.isFrozen(platformPostgres)).toBe(true);
  });
  it("requires the exact activated major; never accepts the future target merely because it exists", () => {
    for (const version of [170000,170012,179999]) expect(isPlatformPostgresVersion(version)).toBe(true);
    for (const version of [160999,180000,180003,"170012",null,NaN,170000.5]) expect(isPlatformPostgresVersion(version)).toBe(false);
  });
});
