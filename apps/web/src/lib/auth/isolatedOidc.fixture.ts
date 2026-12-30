import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import Google from "next-auth/providers/google";
import Keycloak from "next-auth/providers/keycloak";
import type { Page, Route } from "@playwright/test";

type Provider = "google" | "keycloak";
const accounts = "https://accounts.invalid";
const issuer = "https://127.0.0.1:19724";
const opaque = () => randomBytes(32).toString("base64url");
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

// Uses NextAuth's installed Auth.js implementation. Only the IdP and mapping
// from a verified subject to a pre-seeded local account are test substitutes.
export async function isolatedOidc(
  secret: string,
  issue: (req: Request, subject: string) => Promise<unknown>,
) {
  if (process.env.PAYMENT_TEST_DATABASE !== "isolated22" || process.env.V22_TLS !== "1")
    throw Error("isolated fixture only");
  const load = createRequire(import.meta.url);
  const core = createRequire(load.resolve("next-auth")).resolve("@auth/core");
  const { Auth } = await import(/* @vite-ignore */ core);
  const lab = "/private/tmp/zoe22c/lab/";
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const clientSecret = opaque();
  const codes = new Map<string, { subject: string; challenge: string; nonce: string; provider: Provider }>();
  const subjects = new Map<string, string>();
  const callback = (provider: string) => accounts + "/auth/callback/" + provider;
  const server = createServer(
    { key: readFileSync(lab + "server.key"), cert: readFileSync(lab + "server.crt") },
    async (req, res) => {
      const json = (o: object, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(o));
      };
      if (req.url === "/.well-known/openid-configuration")
        return json({
          issuer,
          authorization_endpoint: issuer + "/authorize",
          token_endpoint: issuer + "/token",
          userinfo_endpoint: issuer + "/userinfo",
          jwks_uri: issuer + "/jwks",
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        });
      if (req.url === "/jwks")
        return json({
          keys: [{ ...publicKey.export({ format: "jwk" }), kid: "lab", use: "sig", alg: "RS256" }],
        });
      if (req.url !== "/token" || req.method !== "POST") return json({}, 404);
      let body = "";
      for await (const chunk of req) body += chunk;
      const p = new URLSearchParams(body),
        code = p.get("code") ?? "",
        c = codes.get(code);
      codes.delete(code);
      if (
        !c ||
        p.get("grant_type") !== "authorization_code" ||
        p.get("redirect_uri") !== callback(c.provider) ||
        req.headers.authorization !==
          "Basic " + Buffer.from(c.provider + ":" + clientSecret).toString("base64") ||
        createHash("sha256")
          .update(p.get("code_verifier") ?? "")
          .digest("base64url") !== c.challenge
      )
        return json({ error: "invalid_grant" }, 400);
      const iat = Math.floor(Date.now() / 1000);
      const token =
        b64({ alg: "RS256", kid: "lab" }) +
        "." +
        b64({
          sub: c.subject,
          aud: c.provider,
          iss: issuer,
          iat,
          exp: iat + 90,
          nonce: c.nonce,
          email: c.subject + "@example.invalid",
          email_verified: true,
        });
      json({
        access_token: opaque(),
        token_type: "Bearer",
        expires_in: 90,
        id_token: token + "." + sign("RSA-SHA256", Buffer.from(token), privateKey).toString("base64url"),
      });
    },
  );
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(19724, "127.0.0.1", resolve),
  );
  const options = (clientId: Provider) => ({
    clientId,
    clientSecret,
    issuer,
    checks: ["state", "pkce", "nonce"] as ["state", "pkce", "nonce"],
  });
  const providers = [Google(options("google")), Keycloak(options("keycloak"))];
  async function handle(route: Route) {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin === issuer && url.pathname === "/authorize") {
      const p = url.searchParams,
        provider = p.get("client_id") as Provider;
      const subject = subjects.get(p.get("state") ?? "");
      if (
        !subject ||
        !["google", "keycloak"].includes(provider) ||
        p.get("redirect_uri") !== callback(provider) ||
        p.get("response_type") !== "code" ||
        !p.get("nonce") ||
        !p.get("code_challenge") ||
        p.get("code_challenge_method") !== "S256"
      )
        return route.abort();
      const code = opaque();
      codes.set(code, { subject, provider, nonce: p.get("nonce")!, challenge: p.get("code_challenge")! });
      subjects.delete(p.get("state")!);
      const redirect = new URL(callback(provider));
      redirect.searchParams.set("state", p.get("state")!);
      redirect.searchParams.set("code", code);
      // Use a navigation so the browser processes the cross-site Lax cookie policy.
      return route.fulfill({
        contentType: "text/html",
        body: '<a href="' + redirect.href + '">Allow isolated sign-in</a>',
      });
    }
    if (url.origin !== accounts || !url.pathname.startsWith("/auth/")) return route.fallback();
    const req = new Request(url, {
      headers: await request.allHeaders(),
      method: request.method(),
      body: request.postData(),
    });
    const result: Response = await Auth(req, {
      basePath: "/auth",
      providers,
      secret,
      trustHost: true,
      callbacks: {
        async jwt({
          token,
          account,
        }: {
          token: Record<string, unknown>;
          account?: { provider: string; providerAccountId: string };
        }) {
          if (!account) return token;
          const uid = account.providerAccountId;
          return {
            uid,
            provider: account.provider,
            accounts_audience: "accounts",
            accounts_authority: await issue(req, uid),
          };
        },
      },
    });
    const headers = Object.fromEntries(result.headers);
    if (result.headers.has("set-cookie")) headers["set-cookie"] = result.headers.getSetCookie().join("\n");
    if (result.status === 302 && headers.location === accounts + "/") {
      // Playwright intercepts only the first request of a redirect chain.
      delete headers.location;
      return route.fulfill({
        status: 200,
        headers,
        contentType: "text/html",
        body: '<script>location.replace("/")</script>',
      });
    }
    return route.fulfill({ status: result.status, headers, body: await result.text() });
  }
  async function login(page: Page, provider: Provider, user: string) {
    await page.goto(accounts);
    const href = await page.evaluate(async (provider) => {
      const { csrfToken } = await (await fetch("/auth/csrf")).json();
      const result = await fetch("/auth/signin/" + provider, {
        method: "POST",
        headers: { "X-Auth-Return-Redirect": "1" },
        body: new URLSearchParams({ csrfToken, callbackUrl: location.origin + "/" }),
      });
      return (await result.json()).url;
    }, provider);
    const url = new URL(href);
    if (url.origin !== issuer || !url.searchParams.has("state")) throw Error("OIDC challenge not issued");
    subjects.set(url.searchParams.get("state")!, user);
    await page.goto(href);
    await page.getByRole("link", { name: "Allow isolated sign-in" }).click();
    await page.waitForURL(accounts + "/", { timeout: 4000 });
  }
  return {
    login,
    handle,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
