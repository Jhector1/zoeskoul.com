export type LogoutProvider =
  | "google"
  | "keycloak"
  | "unknown"
  | "signed-out";

export function resolveLogoutProvider(
  token: unknown,
): LogoutProvider {
  if (
    typeof token !== "object" ||
    token === null
  ) {
    return "signed-out";
  }

  const provider =
    "provider" in token
      ? token.provider
      : undefined;

  if (provider === "google") return "google";
  if (provider === "keycloak") return "keycloak";
  return "unknown";
}

export function readKeycloakIdToken(
  token: unknown,
): string | null {
  if (
    resolveLogoutProvider(token) !== "keycloak" ||
    typeof token !== "object" ||
    token === null ||
    !("kc_id_token" in token) ||
    typeof token.kc_id_token !== "string"
  ) {
    return null;
  }

  const idToken = token.kc_id_token.trim();
  return idToken || null;
}

export function buildKeycloakEndSessionUrl(args: {
  issuer: string | null | undefined;
  clientId: string | null | undefined;
  postLogoutRedirect: string;
  idToken: string | null;
}): string | null {
  const issuer = args.issuer?.trim();
  const clientId = args.clientId?.trim();

  if (!issuer || !clientId) return null;

  try {
    const url = new URL(issuer);

    if (
      (url.protocol !== "https:" &&
        url.protocol !== "http:") ||
      url.username ||
      url.password
    ) {
      return null;
    }

    url.pathname =
      `${url.pathname.replace(/\/+$/, "")}` +
      "/protocol/openid-connect/logout";
    url.search = "";
    url.hash = "";
    url.searchParams.set("client_id", clientId);
    url.searchParams.set(
      "post_logout_redirect_uri",
      args.postLogoutRedirect,
    );

    if (args.idToken) {
      url.searchParams.set(
        "id_token_hint",
        args.idToken,
      );
    }

    return url.toString();
  } catch {
    return null;
  }
}
