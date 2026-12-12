export type AdminProduct = "zoebuild" | "zoelearning";
export type AdminHealthScope = AdminProduct | "platform";

export type AdminRoute =
  | { kind: "applications" }
  | { kind: "zoebuild" }
  | { kind: "zoebuild-capabilities" }
  | { kind: "zoebuild-billing" }
  | { kind: "health"; scope: AdminHealthScope }
  | { kind: "overview" }
  | { kind: "questions" }
  | { kind: "curriculum" }
  | { kind: "learning-visibility" }
  | { kind: "public-challenges" }
  | { kind: "promotions" }
  | { kind: "campaigns" }
  | { kind: "learner"; actorKey: string }
  | { kind: "not-found" };

function cleanPathname(pathname: string) {
  const value = pathname.split("?")[0]?.split("#")[0] ?? "/";
  const normalized = value.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return normalized || "/";
}

export function resolveAdminRoute(pathname: string): AdminRoute {
  const path = cleanPathname(pathname);

  if (path === "/") return { kind: "applications" };
  if (path === "/zoebuild") return { kind: "zoebuild" };
  if (path === "/zoebuild/billing") return { kind: "zoebuild-billing" };
  if (path === "/zoebuild/capabilities") return { kind: "zoebuild-capabilities" };
  if (path === "/zoebuild/health") return { kind: "health", scope: "zoebuild" };
  if (path === "/zoelearning/health") return { kind: "health", scope: "zoelearning" };
  if (path === "/system") return { kind: "health", scope: "platform" };
  // Preserve the former Admin overview through /admin and its new product entry.
  if (path === "/zoelearning" || path === "/admin") {
    return { kind: "overview" };
  }

  if (path === "/questions" || path === "/admin/questions" || path === "/zoelearning/questions") {
    return { kind: "questions" };
  }

  if (
    path === "/curriculum" ||
    path === "/curriculum/drafts" ||
    path === "/admin/curriculum" ||
    path === "/zoelearning/curriculum"
  ) {
    return { kind: "curriculum" };
  }

  if (path === "/learning-visibility" || path === "/admin/learning-visibility" || path === "/zoelearning/learning-visibility") {
    return { kind: "learning-visibility" };
  }

  if (
    path === "/public-challenges" ||
    path === "/admin/public-challenges"
  ) {
    return { kind: "public-challenges" };
  }

  if (path === "/promotions" || path === "/admin/promotions") {
    return { kind: "promotions" };
  }

  if (path === "/campaigns" || path === "/admin/campaigns" || path === "/zoelearning/campaigns") {
    return { kind: "campaigns" };
  }

  const match = path.match(/^\/(?:admin\/|zoelearning\/)?learners\/([^/]+)$/);
  if (match?.[1]) {
    try {
      return {
        kind: "learner",
        actorKey: decodeURIComponent(match[1]),
      };
    } catch {
      return { kind: "not-found" };
    }
  }

  return { kind: "not-found" };
}

export function learnerHref(actorKey: string) {
  return `/learners/${encodeURIComponent(actorKey)}`;
}
