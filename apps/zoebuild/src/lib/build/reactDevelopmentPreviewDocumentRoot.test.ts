import { describe, it, expect } from "vitest";
import {
  isTrustedDevelopmentPreviewRoot,
  developmentPreviewDocumentUrl,
} from "./reactDevelopmentPreviewDocumentRoot";
const durable = "https://p-me-ca978112ca.preview.test/";

describe("ZoeBuild-only development document root", () => {
  it("accepts only exact saved-preview read grants, never untrusted origins", () => {
    for (const path of [durable]) {
      expect(isTrustedDevelopmentPreviewRoot(path)).toBe(true);
      expect(developmentPreviewDocumentUrl(path, "/")).toBe(path);
      expect(developmentPreviewDocumentUrl(path, "/about?q=1#h")).toBe(path+"about?q=1#h");
      expect(developmentPreviewDocumentUrl(path, "/about")).toBe(path + "about");
    }
    for (const value of [
      "https://evil.example/", "//evil.example/", "/untrusted/",
      durable + "?x=1", durable + "#hash", durable.slice(0, -1),
      "https://p-me-ca978112ca.preview.test:443/","https://P-me-ca978112ca.preview.test/",
    ]) {
      expect(isTrustedDevelopmentPreviewRoot(value)).toBe(false);
    }
  });
  it("never turns browser navigation into external or traversal requests", () => {
    for (const page of ["//evil", "/../x", "/%2e%2e/x", "/api?hi=1", "/%2f#h", "/a\\b", "http://evil", "/a//b", "/a/."]) {
      expect(() => developmentPreviewDocumentUrl(durable, page)).toThrow();
    }
  });
  it("rejects invalid or non-development document roots rather than rendering them", () => {
    expect(isTrustedDevelopmentPreviewRoot(durable)).toBe(true);
    expect(isTrustedDevelopmentPreviewRoot("https://invalid.preview.test/")).toBe(false);
    expect(isTrustedDevelopmentPreviewRoot("/api/build/projects/p/preview/preview_a/content/immutable/")).toBe(false);
  });
});
