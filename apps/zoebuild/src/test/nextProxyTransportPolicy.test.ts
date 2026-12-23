import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { ZOEBUILD_PROJECT_LIMITS } from "../../../../packages/build-contracts/src/zoebuildResourcePolicy";

describe("Next proxy transport policy", () => {
  it("does not silently truncate a valid source-save request before route admission", () => {
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe(ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes);
  });
});
