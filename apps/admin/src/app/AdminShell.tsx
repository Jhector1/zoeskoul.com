import { buildWebsiteLogoutConfirmationUrl, type AppSessionResponse } from "@zoeskoul/auth-client";
import { useEffect, useState } from "react";

import type { AdminAppAccess } from "@/app/AdminAccessGate";
import { AdminLink } from "@/app/navigation";
import { resolveAdminRoute } from "@/app/adminRoutes";
import { adminRouteCenter, canOpenAdminRoute, getAdminNavigation } from "@/app/adminApplicationNavigation";
import { BuilderBillingPlansPage } from "@/features/platform/BuilderBillingPlansPage";
import { AdminCapabilitiesPage } from "@/features/platform/AdminCapabilitiesPage";
import { AdminApplicationsPage, ZoeBuildOverview, AdminHealthPage } from "@/features/platform/AdminApplicationsPage";
import { CurriculumDraftsPage } from "@/features/curriculum/CurriculumDraftsPage";
import { LearningVisibilityPage } from "@/features/curriculum/LearningVisibilityPage";
import { AdminDashboard } from "@/features/dashboard/AdminDashboard";
import { LearnerDetail } from "@/features/learners/LearnerDetail";
import { BillingPromotionManager } from "@/features/promotions/BillingPromotionManager";
import { StudentCampaignManager } from "@/features/campaigns/StudentCampaignManager";
import { PublicChallengesPage } from "@/features/public-challenges/PublicChallengesPage";
import { QuestionAnalytics } from "@/features/questions/QuestionAnalytics";

type AuthenticatedSession = Extract<
  AppSessionResponse,
  { authenticated: true }
>;

export function AdminShell(props: {
  apiOrigin: string;
  websiteOrigin: string;
  session: AuthenticatedSession;
  access: AdminAppAccess;
}) {
  const [location, setLocation] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  useEffect(() => {
    const onPopState = () => {
      setLocation({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const route = resolveAdminRoute(location.pathname);
  const visibleNavItems = getAdminNavigation(route, props.access);
  if (!canOpenAdminRoute(props.access, route, location.pathname)) {
    return (
      <main className="access-screen">
        <section className="access-card">
          <p className="eyebrow">Access required</p>
          <h1>This account cannot open this Admin page</h1>
          <a className="button button-secondary" href={props.websiteOrigin}>Return to ZoeSkoul</a>
        </section>
      </main>
    );
  }

  if (route.kind === "applications") {
    return <AdminApplicationsPage websiteOrigin={props.websiteOrigin}/>;
  }

  const center = adminRouteCenter(route);
  const centerName = !props.access.isAdmin ? "Public Challenges" :
    center === "zoebuild" ? "ZoeBuild" :
    center === "zoelearning" ? "ZoeLearning" : "Platform";

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar">
        <div>
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">Z</div>
            <div>
              <strong>{centerName}</strong>
              <span>ZoeSkoul Admin</span>
            </div>
          </div>

          {props.access.isAdmin ? (
            <AdminLink className="admin-center-back" href="/">← All applications</AdminLink>
          ) : null}
          <nav className="admin-nav" aria-label={`${centerName} navigation`}>
            {visibleNavItems.map((item) => (
              <AdminLink
                key={item.href}
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                className={
                  item.active
                    ? "admin-nav-link is-active"
                    : "admin-nav-link"
                }
              >
                <span className="nav-dot" aria-hidden="true" />
                {item.label}
              </AdminLink>
            ))}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="admin-user">
            <span className="admin-user-avatar" aria-hidden="true">
              {(props.session.user.name ??
                props.session.user.email ??
                "A")
                .slice(0, 1)
                .toUpperCase()}
            </span>
            <span className="admin-user-copy">
              <strong>
                {props.session.user.name ?? "Administrator"}
              </strong>
              <span>
                {props.session.user.email ?? props.session.user.id}
              </span>
            </span>
          </div>
          <a
            className="sidebar-external-link"
            href={props.websiteOrigin}
          >
            Open ZoeSkoul
          </a>
          <a className="sidebar-external-link" href={buildWebsiteLogoutConfirmationUrl({websiteOrigin:props.websiteOrigin})}>Sign out</a>
        </div>
      </aside>

      <div className="admin-mobile-nav">
        <a className="mobile-nav-link" href={buildWebsiteLogoutConfirmationUrl({websiteOrigin:props.websiteOrigin})}>Sign out</a>
        {props.access.isAdmin ? (
          <AdminLink className="mobile-nav-link" href="/">← Applications</AdminLink>
        ) : null}
        {visibleNavItems.map((item) => (
          <AdminLink
            key={item.href}
            href={item.href}
            aria-current={item.active ? "page" : undefined}
            className={
              item.active
                ? "mobile-nav-link is-active"
                : "mobile-nav-link"
            }
          >
            {item.label}
          </AdminLink>
        ))}
      </div>

      <main className="admin-main">
        {route.kind === "zoebuild" ? <ZoeBuildOverview apiOrigin={props.apiOrigin} /> : null}
        {route.kind === "zoebuild-billing" ? <BuilderBillingPlansPage apiOrigin={props.apiOrigin} /> : null}
        {route.kind === "zoebuild-capabilities" ? <AdminCapabilitiesPage apiOrigin={props.apiOrigin} /> : null}
        {route.kind === "health" ? <AdminHealthPage key={route.scope} scope={route.scope} apiOrigin={props.apiOrigin} /> : null}
        {route.kind === "overview" ? (
          <AdminDashboard
            apiOrigin={props.apiOrigin}
            search={location.search}
          />
        ) : null}

        {route.kind === "questions" ? (
          <QuestionAnalytics
            apiOrigin={props.apiOrigin}
            search={location.search}
          />
        ) : null}

        {route.kind === "curriculum" ? (
          <CurriculumDraftsPage />
        ) : null}

        {route.kind === "learning-visibility" ? (
          <LearningVisibilityPage apiOrigin={props.apiOrigin} />
        ) : null}

        {route.kind === "public-challenges" ? (
          <PublicChallengesPage
            apiOrigin={props.apiOrigin}
          />
        ) : null}

        {route.kind === "promotions" ? (
          <BillingPromotionManager
            apiOrigin={props.apiOrigin}
          />
        ) : null}

        {route.kind === "campaigns" ? (
          <StudentCampaignManager
            apiOrigin={props.apiOrigin}
          />
        ) : null}

        {route.kind === "learner" ? (
          <LearnerDetail
            apiOrigin={props.apiOrigin}
            actorKey={route.actorKey}
            search={location.search}
          />
        ) : null}

        {route.kind === "not-found" ? (
          <section className="page-state">
            <p className="eyebrow">Not found</p>
            <h1>This Admin page does not exist</h1>
            <AdminLink className="button button-primary" href="/">
              Return to applications
            </AdminLink>
          </section>
        ) : null}
      </main>
    </div>
  );
}
