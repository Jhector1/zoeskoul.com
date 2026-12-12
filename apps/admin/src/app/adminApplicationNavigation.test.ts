import { describe, expect, it } from "vitest";
import { resolveAdminRoute } from "./adminRoutes";
import { adminApplications, adminRouteCenter, adminRouteProduct, canOpenAdminRoute, getAdminNavigation } from "./adminApplicationNavigation";

const admin = { isAdmin: true, canPublishChallenges: true };
const publisher = { isAdmin: false, canPublishChallenges: true };
const denied = { isAdmin: false, canPublishChallenges: false };

describe("Admin application entry points", () => {
  it("uses separate product roots and health scopes", () => {
    expect(resolveAdminRoute("/")).toEqual({ kind: "applications" });
    expect(resolveAdminRoute("/zoebuild")).toEqual({ kind: "zoebuild" });
    expect(resolveAdminRoute("/zoelearning")).toEqual({ kind: "overview" });
    expect(resolveAdminRoute("/zoebuild/health")).toEqual({ kind: "health", scope: "zoebuild" });
    expect(resolveAdminRoute("/zoebuild/capabilities")).toEqual({kind:"zoebuild-capabilities"});
    expect(resolveAdminRoute("/zoebuild/feature-flags")).toEqual({kind:"not-found"});
    expect(resolveAdminRoute("/zoelearning/health")).toEqual({ kind: "health", scope: "zoelearning" });
    expect(resolveAdminRoute("/system")).toEqual({ kind: "health", scope: "platform" });
  });
  it("keeps compact and compatibility learning links", () => {
    for (const prefix of ["", "/admin", "/zoelearning"]) {
      for (const kind of ["questions", "curriculum", "learning-visibility", "campaigns"]) {
        expect(resolveAdminRoute(`${prefix}/${kind}`)).toEqual({ kind });
      }
      expect(resolveAdminRoute(`${prefix}/learners/guest%3A7`)).toEqual({ kind: "learner", actorKey: "guest:7" });
    }
    expect(resolveAdminRoute("/admin")).toEqual({ kind: "overview" });
  });
  it("rejects unknown and malformed child routes", () => {
    for (const path of ["/zoebuild/curriculum", "/zoelearning/unknown", "/zoelearning/learners/%ZZ", "/zoebuild/health/extra"]) {
      expect(resolveAdminRoute(path)).toEqual({ kind: "not-found" });
    }
  });
  it("does not expose another product's operational navigation", () => {
    const build = getAdminNavigation(resolveAdminRoute("/zoebuild"), admin);
    expect(build.map(item => item.href)).toContain("/zoebuild/health");
    expect(build.map(item => item.href)).not.toContain("/zoelearning/curriculum");
    const learn = getAdminNavigation(resolveAdminRoute("/admin/questions"), admin);
    expect(learn.map(item => item.href)).toContain("/zoelearning/health");
    expect(learn.find(item => item.active)?.href).toBe("/zoelearning/questions");
    expect(adminRouteProduct(resolveAdminRoute("/learners/user%3A1"))).toBe("zoelearning");
  });
  it("has no navigation on the application launcher or unknown routes", () => {
    for (const path of ["/", "/unknown"]) {
      const route = resolveAdminRoute(path);
      expect(adminRouteCenter(route)).toBe(null);
      expect(getAdminNavigation(route, admin)).toEqual([]);
    }
  });
  it("uses exclusive navigation for each center including legacy aliases", () => {
    const build = ["/zoebuild", "/zoebuild/health", "/zoebuild/capabilities", "/zoebuild/billing"];
    const learning = ["/zoelearning", "/zoelearning/health", "/zoelearning/questions", "/zoelearning/curriculum", "/zoelearning/learning-visibility", "/zoelearning/campaigns", "/promotions", "/public-challenges"];
    const platform = ["/system"];
    for (const [paths, scope, expected] of [
      [build, "zoebuild", build],
      [[...learning, "/admin", "/questions", "/admin/curriculum", "/learners/user%3A1", "/admin/promotions", "/admin/public-challenges"], "zoelearning", learning],
      [platform, "platform", platform],
    ] as const) {
      for (const path of paths) {
        const route = resolveAdminRoute(path);
        expect(adminRouteCenter(route)).toBe(scope);
        expect(getAdminNavigation(route, admin).map(item => item.href)).toEqual(expected);
      }
    }
    expect(getAdminNavigation(resolveAdminRoute("/zoebuild"), publisher)).toEqual([]);
  });
  it("keeps Platform Health infrastructure-only and existing learning tools accessible", () => {
    expect(getAdminNavigation(resolveAdminRoute("/system"), admin)).toEqual([
      { href: "/system", label: "Platform Health", active: true },
    ]);
    for (const [path, canonical] of [
      ["/promotions", "/promotions"], ["/admin/promotions", "/promotions"],
      ["/public-challenges", "/public-challenges"], ["/admin/public-challenges", "/public-challenges"],
    ]) {
      const route = resolveAdminRoute(path);
      expect(adminRouteProduct(route)).toBe("zoelearning");
      expect(canOpenAdminRoute(admin, route, path)).toBe(true);
      expect(getAdminNavigation(route, admin).find(item => item.active)?.href).toBe(canonical);
      expect(getAdminNavigation(route, admin).map(item => item.href)).not.toContain("/system");
    }
    const build = getAdminNavigation(resolveAdminRoute("/zoebuild"), admin).map(item => item.href);
    expect(build).not.toContain("/promotions");
    expect(build).not.toContain("/public-challenges");
  });
  it("keeps publisher access restricted during in-app navigation", () => {
    for (const path of ["/", "/admin", "/zoebuild", "/zoebuild/health", "/zoebuild/capabilities", "/zoelearning", "/zoelearning/health", "/system", "/promotions", "/curriculum"]) {
      expect(canOpenAdminRoute(publisher, resolveAdminRoute(path), path)).toBe(false);
      expect(canOpenAdminRoute(denied, resolveAdminRoute(path), path)).toBe(false);
    }
    for (const path of ["/public-challenges", "/admin/public-challenges"]) {
      expect(canOpenAdminRoute(publisher, resolveAdminRoute(path), path)).toBe(true);
      expect(canOpenAdminRoute(denied, resolveAdminRoute(path), path)).toBe(false);
    }
    expect(getAdminNavigation(resolveAdminRoute("/public-challenges"), publisher).map(item => item.href)).toEqual(["/public-challenges"]);
    expect(getAdminNavigation(resolveAdminRoute("/"), denied)).toEqual([]);
  });
  it("every navigation link resolves and has exactly one active entry on concrete pages", () => {
    const paths = [ "/zoebuild", "/zoelearning", "/zoebuild/health", "/zoebuild/capabilities", "/zoelearning/health", "/system", "/questions", "/curriculum", "/campaigns", "/promotions", "/public-challenges", "/learners/user%3A1"];
    for (const path of paths) {
      const route = resolveAdminRoute(path);
      const items = getAdminNavigation(route, admin);
      expect(items.filter(item => item.active)).toHaveLength(1);
      for (const item of items) expect(resolveAdminRoute(item.href).kind).not.toBe("not-found");
    }
    expect(adminApplications.map(app => app.id)).toEqual(["zoebuild", "zoelearning"]);
  });
});

it("restricts billing plan management to administrators",()=>{
 const path="/zoebuild/billing",route=resolveAdminRoute(path);
 expect(route).toEqual({kind:"zoebuild-billing"});
 expect(canOpenAdminRoute(publisher,route,path)).toBe(false);
 expect(getAdminNavigation(route,admin).find(item=>item.active)?.href).toBe(path);
});
