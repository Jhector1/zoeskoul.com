import {
  getLocalAppOrigin,
  getProductionAppOrigin,
  normalizeConfiguredAppOrigin,
  normalizeSupportedLocale,
  resolveAppOrigin,
  type ZoeSkoulDeploymentEnvironment,
} from "./index";
import { getConfiguredBrowserOrigins } from "./configuredBrowserOrigins";
import { isSha256, safeBuilderPath } from "./buildHandoffReturn";

/** Product is branding metadata, never an authorization or billing grant. */
export const signupProducts = {
  zoeskoul: { name: "ZoeSkoul", tagline: "Learn. Create. Grow.", action: "Start learning", description: "Explore courses, practice new skills, and join tutoring sessions in one place.", detail: "Explore the course library, practice at your own pace and find support when you need it." },
  zoebuild: { name: "ZoeBuild", tagline: "Create.", action: "Start building", description: "Create websites and applications with AI, customize your project, and publish when you are ready.", detail: "Start a project with Zoé, refine your design and manage your website in one workspace." },
  zoecommerce: { name: "ZoeCommerce", tagline: "Sell.", action: "Start selling", description: "Create and manage your online store, products, and orders.", detail: "Build your storefront and manage your commerce operations in one place." },
  zoemail: { name: "ZoeMail", tagline: "Communicate.", action: "Open ZoeMail", description: "Manage business email and communicate with your customers.", detail: "Get started with your business communication workspace." },
} as const;
export type SignupProduct = keyof typeof signupProducts;
export type SignupContext = Readonly<{ product: SignupProduct; locale: string }>;
export function isSignupProduct(value: unknown): value is SignupProduct {
  return typeof value === "string" && Object.hasOwn(signupProducts, value);
}

export function signupDeploymentEnvironment(): ZoeSkoulDeploymentEnvironment {
  if (process.env.NODE_ENV === "test") return "test";
  if (process.env.NODE_ENV === "development") return "development";
  if (process.env.VERCEL_ENV === "preview") return "preview";
  return process.env.NODE_ENV === "production" ? "production" : "development";
}

function secureOrigin(value: string | null): string | null {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol === "https:") return url.origin;
  const environment = signupDeploymentEnvironment();
  return (environment === "development" || environment === "test") &&
    (url.origin === "http://mail.localhost:3006" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) ? url.origin : null;
}

function configuredFutureOrigins() {
  const approved = getConfiguredBrowserOrigins();
  const commerce = secureOrigin(normalizeConfiguredAppOrigin(process.env.ZOESKOUL_COMMERCE_ORIGIN));
  const mail = secureOrigin(normalizeConfiguredAppOrigin(process.env.ZOESKOUL_MAIL_ORIGIN));
  const reserved = new Set(["https://accounts.zoeskoul.com", ...(["website", "zoebuild", "admin", "student", "teacher"] as const).flatMap(id => [getProductionAppOrigin(id), getLocalAppOrigin(id)]),
    normalizeConfiguredAppOrigin(process.env.NEXT_PUBLIC_WEBSITE_ORIGIN),
    normalizeConfiguredAppOrigin(process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN)]);
  const admit = (origin: string | null) => origin && !reserved.has(origin) && approved.has(origin) ? origin : null;
  // Ambiguous configured identities must not be attributed to either product.
  return commerce && commerce === mail ? { zoecommerce: null, zoemail: null } : { zoecommerce: admit(commerce), zoemail: admit(mail) };
}

export function signupProductOrigin(product: SignupProduct): string | null {
  if (product === "zoeskoul" || product === "zoebuild") {
    return secureOrigin(resolveAppOrigin({
      appId: product === "zoeskoul" ? "website" : "zoebuild",
      configuredOrigin: product === "zoeskoul" ? process.env.NEXT_PUBLIC_WEBSITE_ORIGIN : process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN,
      deploymentEnvironment: signupDeploymentEnvironment(),
    }));
  }
  return configuredFutureOrigins()[product];
}

/** Accept only the server-validated return URL, not a client-supplied product label. */
export function signupContextForCallback(validatedCallback: string): SignupContext {
  try {
    const url = new URL(validatedCallback);
    const school = signupProductOrigin("zoeskoul");
    const builder = signupProductOrigin("zoebuild");
    const locale = normalizeSupportedLocale(url.pathname.split("/")[1]);
    if (!url.username && !url.password) {
      // ZoeBuild's established flow first returns to Web's ticket issuer.
      if (school && url.origin === school && url.pathname === "/api/auth/build-handoff/issue" &&
          isSha256(url.searchParams.get("state"))) {
        const returnTo = safeBuilderPath(url.searchParams.get("returnTo"));
        return { product: "zoebuild", locale: normalizeSupportedLocale(returnTo.split("/")[1]) };
      }
      if (builder && url.origin === builder && builder !== school) return { product: "zoebuild", locale };
      const future = configuredFutureOrigins();
      for (const product of ["zoecommerce", "zoemail"] as const) {
        if (future[product] && url.origin === future[product] && url.origin !== school && url.origin !== builder) return { product, locale };
      }
    }
    return { product: "zoeskoul", locale };
  } catch {
    return { product: "zoeskoul", locale: "en" };
  }
}

export function signupWelcomeUrl(product: SignupProduct, locale: string): string | null {
  const origin = signupProductOrigin(product);
  if (!origin) return null;
  const lang = normalizeSupportedLocale(locale);
  return new URL(product === "zoebuild" ? `/${lang}/projects` : product === "zoeskoul" ? `/${lang}` : "/", origin).toString();
}

/** Display branding and welcome attribution share the same validated callback policy. */
export function authenticationProductName(validatedCallback: string): string {
  return signupProducts[signupContextForCallback(validatedCallback).product].name;
}
