import type { AdminProduct, AdminRoute } from "./adminRoutes";

export const adminApplications = [
  { id: "zoebuild", name: "ZoeBuild", href: "/zoebuild", healthHref: "/zoebuild/health",
    description: "Website projects, AI editing, previews, publishing and hosting." },
  { id: "zoelearning", name: "ZoeLearning", href: "/zoelearning", healthHref: "/zoelearning/health",
    description: "Learner activity, curriculum, course visibility and learning runtimes." },
] as const satisfies readonly { id: AdminProduct; name: string; href: string; healthHref: string; description: string }[];

type Access = { isAdmin: boolean; canPublishChallenges: boolean };
type NavItem = { href: string; label: string; active: boolean };

// The outer gate owns session loading. Also enforce the current route here:
// SPA popstate can change the route without remounting the access gate.
export function canOpenAdminRoute(access: Access, route: AdminRoute, pathname: string): boolean {
  return access.isAdmin || (access.canPublishChallenges && route.kind === "public-challenges" &&
    (pathname === "/public-challenges" || pathname === "/admin/public-challenges"));
}

export function adminRouteProduct(route: AdminRoute): AdminProduct | null {
  switch (route.kind) {
    case "zoebuild": case "zoebuild-capabilities": case "zoebuild-billing": return "zoebuild";
    case "health": return route.scope === "platform" ? null : route.scope;
    case "overview": case "questions": case "curriculum": case "learning-visibility":
    case "campaigns": case "learner": case "promotions":
    case "public-challenges": return "zoelearning";
    default: return null;
  }
}

// Each center owns its navigation. The launcher has no sidebar.
export function adminRouteCenter(route: AdminRoute): AdminProduct | "platform" | null {
  const product = adminRouteProduct(route);
  if (product) return product;
  if (route.kind === "health" && route.scope === "platform") return "platform";
  return null;
}

export function getAdminNavigation(route: AdminRoute, access: Access): NavItem[] {
  if (!access.isAdmin) return access.canPublishChallenges && route.kind === "public-challenges" ? [
    { href: "/public-challenges", label: "Public Challenges", active: true },
  ] : [];
  const center = adminRouteCenter(route);
  if (center === "zoebuild") return [
    { href: "/zoebuild", label: "Overview", active: route.kind === "zoebuild" },
    { href: "/zoebuild/health", label: "Health Center", active: route.kind === "health" },
    { href: "/zoebuild/capabilities", label: "Capabilities & Policies", active: route.kind === "zoebuild-capabilities" },
    { href: "/zoebuild/billing", label: "Billing plans", active: route.kind === "zoebuild-billing" },
  ];
  if (center === "zoelearning") return [
    { href: "/zoelearning", label: "Overview", active: route.kind === "overview" || route.kind === "learner" },
    { href: "/zoelearning/health", label: "Health Center", active: route.kind === "health" },
    { href: "/zoelearning/questions", label: "Questions", active: route.kind === "questions" },
    { href: "/zoelearning/curriculum", label: "Curriculum", active: route.kind === "curriculum" },
    { href: "/zoelearning/learning-visibility", label: "Course visibility", active: route.kind === "learning-visibility" },
    { href: "/zoelearning/campaigns", label: "Campaigns", active: route.kind === "campaigns" },
    { href: "/promotions", label: "Promotions", active: route.kind === "promotions" },
    { href: "/public-challenges", label: "Public Challenges", active: route.kind === "public-challenges" },
  ];
  if (center === "platform") return [
    { href: "/system", label: "Platform Health", active: route.kind === "health" },
  ];
  return [];
}
