import { after } from "next/server";

import "server-only";
import { createPlatformAuth, type PlatformAuthFactoryOptions } from "@zoeskoul/platform-auth";

import { ensureStudentCampaignTutoringGrants } from "../campaigns/studentCampaignGrants";
import { createUserWithWelcome, dispatchPendingWelcome } from "../email/welcomeDelivery";
import { rememberSignupCallback } from "./signupContext";
import { resolveAuthRedirect } from "@zoeskoul/app-config/auth-redirect";
import { prisma } from "../prisma";

/** The same account creation, OAuth and post-sign-in lifecycle for both hosts.
 * Product-specific session policies are supplied by the calling host. */
export function createPlatformIdentityAuth(options: Pick<PlatformAuthFactoryOptions, "resolveRedirect" | "signInPath" | "verifiedAccountsIdentity" | "accountsOAuthFlow" | "accountsSessionAuthority"> = {}) {
  return createPlatformAuth({
    ...options,
    prisma,
    signInPath: options.signInPath ?? "/authenticate",
    createUser: createUserWithWelcome,

    resolveRedirect: options.resolveRedirect ?? function ({ url, baseUrl }) {
      const callback = resolveAuthRedirect({
        url,
        baseUrl,
        includeLocalApps: process.env.NODE_ENV !== "production",
      });
      rememberSignupCallback(callback);
      return callback;
    },

    onCreateUser(user) {
      const userId = user.id;
      if (!userId) return;

      after(async () => {
        try {
          const grants = await ensureStudentCampaignTutoringGrants(userId);
          if (grants > 0) {
            console.info("[auth][student-campaign-grant] applied", {
              userId,
              grants,
            });
          }
        } catch (error) {
          console.error("[auth][student-campaign-grant] failed", {
            userId,
            error,
          });
        }
      });
    },

    onSignIn(user) {
      const userId = user.id;
      if (!userId) return;
      after(async () => {
        try {
          await dispatchPendingWelcome(userId);
        } catch {
          // Avoid logging provider response bodies or recipient information.
          console.error("[auth][welcome-email] receipt processing unavailable", { userId });
        }
      });
    },
  });
}
