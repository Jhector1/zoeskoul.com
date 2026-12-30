import NextAuth, { customFetch } from "next-auth";
import Keycloak from "next-auth/providers/keycloak";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { PrismaAdapter } from "@auth/prisma-adapter";

import {ACCOUNTS_EXCHANGE_PROVIDER} from "./accountsExchange";
export { getToken as readPlatformToken } from "next-auth/jwt";
export {ACCOUNTS_EXCHANGE_PROVIDER};
export type AccountsSessionProof = Readonly<{epoch:string;expiresAt:number;browser?:string}>;
export type VerifiedAccountsIdentity = Readonly<{id:string; name:string|null; email:string|null; image:string|null; provider:"google"|"keycloak"; keycloakIdToken?:string; authority:AccountsSessionProof}>;
export type AccountsSessionAuthority = Readonly<{
  audience: "accounts"|"website"|"zoemail";
  issue?: (userId:string)=>Promise<AccountsSessionProof|null>;
  verify: (userId:unknown,proof:unknown)=>Promise<boolean>;
}>;

type SessionProfileToken = {
  uid?: unknown;
  sub?: string;
  name?: string | null;
  email?: string | null;
  picture?: string | null;
  provider?: unknown;
  kc_id_token?: unknown;
  accounts_flow?: unknown;
  accounts_authority?: unknown;
  accounts_audience?: unknown;
};

type SessionProfileUser = {
  id?: string | null;
  name?: string | null;
  email?: string | null;
  image?: string | null;
};

export type PlatformAuthCreatedUser = Readonly<{
  id?: string | null;
  name?: string | null;
  email?: string | null;
  image?: string | null;
}>;

export type PlatformAuthCreateUser = NonNullable<ReturnType<typeof PrismaAdapter>["createUser"]>;
export function createPlatformAdapter(prisma:Parameters<typeof PrismaAdapter>[0]) { return PrismaAdapter(prisma); }

export type PlatformAuthFactoryOptions = Readonly<{
  prisma: Parameters<typeof PrismaAdapter>[0];
  signInPath?: string;
  /** Server-only, request-local verified exchange. Never authorize from client fields. */
  verifiedAccountsIdentity?: () => VerifiedAccountsIdentity | null;
  /** Restrict central OAuth JWTs to the actual verified flow. */
  accountsOAuthFlow?: () => string | undefined;
  accountsSessionAuthority?: AccountsSessionAuthority;
  onCreateUser?: (user: PlatformAuthCreatedUser) => void | Promise<void>;
  onSignIn?: (user: PlatformAuthCreatedUser) => void | Promise<void>;
  /** Optional canonical adapter override for atomic account-creation metadata. */
  createUser?: PlatformAuthCreateUser;
  resolveRedirect?: (args: Readonly<{
    url: string;
    baseUrl: string;
  }>) => string | Promise<string>;
}>;

const KEYCLOAK_DISCOVERY_SUFFIX = "/.well-known/openid-configuration";

function applyUserProfileToToken(
  token: SessionProfileToken,
  user: SessionProfileUser,
) {
  if (user.id) token.uid = user.id;
  token.name = user.name ?? null;
  token.email = user.email ?? null;
  token.picture = user.image ?? null;
}

async function refreshTokenProfileFromDatabase(
  prisma: PlatformAuthFactoryOptions["prisma"],
  token: SessionProfileToken,
) {
  const userId =
    typeof token.uid === "string"
      ? token.uid
      : typeof token.sub === "string"
        ? token.sub
        : null;
  const email =
    typeof token.email === "string" && token.email.trim()
      ? token.email.trim()
      : null;

  let user = userId
    ? await (prisma as any).user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, image: true },
      })
    : null;

  if (!user && email) {
    user = await (prisma as any).user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, image: true },
    });
  }

  if (user) applyUserProfileToToken(token, user);
}

const keycloakFetch: typeof fetch = async (input, init) => {
  const requestUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  const url = new URL(requestUrl);

  if (!url.pathname.endsWith(KEYCLOAK_DISCOVERY_SUFFIX)) {
    return fetch(input, init);
  }

  const headers = new Headers(input instanceof Request ? input.headers : undefined);

  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => {
      headers.set(key, value);
    });
  }

  headers.set("accept", "application/json");
  headers.set("user-agent", "zoeskoul-auth/1.0");

  const response = await fetch(input, {
    ...init,
    headers,
    cache: "no-store",
    redirect: "follow",
  });

  const responseText = await response.clone().text();
  let metadataIssuer: string | null = null;

  try {
    const metadata = JSON.parse(responseText) as { issuer?: unknown };
    if (typeof metadata.issuer === "string") {
      metadataIssuer = metadata.issuer;
    }
  } catch {
    // Preserve diagnostic behavior for non-JSON proxy/WAF responses.
  }

  const expectedIssuer = process.env.KEYCLOAK_ISSUER ?? null;
  const details = {
    url: url.toString(),
    status: response.status,
    ok: response.ok,
    contentType: response.headers.get("content-type"),
    location: response.headers.get("location"),
    server: response.headers.get("server"),
    cfRay: response.headers.get("cf-ray"),
    metadataIssuer,
    expectedIssuer,
    bodyPreview:
      response.ok && metadataIssuer === expectedIssuer
        ? undefined
        : responseText.slice(0, 500),
  };

  if (response.ok && metadataIssuer === expectedIssuer) {
    console.info("[auth][keycloak-discovery] success", details);
  } else {
    console.error("[auth][keycloak-discovery] failure", details);
  }

  return response;
};

export function createPlatformAuth(options: PlatformAuthFactoryOptions) {
  const signInPath = options.signInPath ?? "/authenticate";

  const adapter = createPlatformAdapter(options.prisma);
  if (options.createUser) adapter.createUser = options.createUser;
  return NextAuth({
    adapter,
    session: { strategy: "jwt" },
    // Auth.js may otherwise include provider details in error causes. The
    // exchange reports only its own fixed failure categories.
    ...(options.verifiedAccountsIdentity ? {logger:{error:()=>console.error("Accounts Auth.js session error")}} : {}),

    pages: {
      signIn: signInPath,
      error: signInPath,
    },

    events: {
      async createUser({ user }) {
        await options.onCreateUser?.({ id: user.id, name: user.name, email: user.email, image: user.image });
      },
      async signIn({ user }) {
        await options.onSignIn?.({ id: user.id, name: user.name, email: user.email, image: user.image });
      },
    },

    providers: [
      ...(options.verifiedAccountsIdentity ? [Credentials({
        id: ACCOUNTS_EXCHANGE_PROVIDER, name: "Accounts session exchange", credentials: {},
        async authorize() {
          const user = options.verifiedAccountsIdentity?.();
          return user ? {id:user.id,name:user.name,email:user.email,image:user.image} : null;
        },
      })] : []),
      ...(options.accountsSessionAuthority?.audience!=="website" && options.accountsSessionAuthority?.audience!=="zoemail" ? [Keycloak({
        [customFetch]: keycloakFetch,
        issuer: process.env.KEYCLOAK_ISSUER!,
        clientId: process.env.KEYCLOAK_CLIENT_ID!,
        clientSecret: process.env.KEYCLOAK_CLIENT_SECRET!,
        authorization: {
          params: { scope: "openid profile email" },
        },
      }),

      Google({
        clientId: process.env.ZOESKOUL_GOOGLE_CLIENT_ID!,
        clientSecret: process.env.ZOESKOUL_GOOGLE_CLIENT_SECRET!,
      })] : []),
    ],

    callbacks: {
      async signIn({account}) {
        // An expired or unverified central OAuth flow must not create a user.
        if(options.accountsOAuthFlow)return (account?.provider === "google" || account?.provider === "keycloak") && !!options.accountsOAuthFlow();
        // In central mode Web is a consumer, not a second OAuth issuer.
        if(options.accountsSessionAuthority)return account?.provider===ACCOUNTS_EXCHANGE_PROVIDER && !!options.verifiedAccountsIdentity?.();
        return true;
      },
      async redirect({ url, baseUrl }) {
        if (options.resolveRedirect) {
          return options.resolveRedirect({ url, baseUrl });
        }

        if (url.startsWith("/")) {
          return `${baseUrl}${url}`;
        }

        try {
          const parsed = new URL(url);
          if (parsed.origin === baseUrl) return url;
        } catch {
          // Fall through to the safe base URL.
        }

        return baseUrl;
      },

      async jwt({ token, user, account, trigger, session }) {
        const authority = options.accountsSessionAuthority;
        const profile = token as SessionProfileToken;
        // A pilot token must never degrade into an unrestricted legacy JWT
        // when the pilot is disabled. Existing production JWTs are untouched.
        if(!authority && profile.accounts_authority!==undefined)return null;
        if(authority){
          try {
            if(account?.provider===ACCOUNTS_EXCHANGE_PROVIDER){
              const verified=options.verifiedAccountsIdentity?.();
              if(!verified || user?.id!==verified.id)throw Error("ACCOUNTS_SESSION_REJECTED");
              profile.accounts_authority=verified.authority;
              profile.accounts_audience=authority.audience;
            } else if(account){
              if(!authority.issue || !options.accountsOAuthFlow?.() || !user?.id || (account.provider!=="google" && account.provider!=="keycloak"))return null;
              const proof=await authority.issue(user.id);
              if(!proof || !await authority.verify(user.id,proof))return null;
              profile.accounts_authority=proof;
              profile.accounts_audience=authority.audience;
            } else if(profile.accounts_audience!==authority.audience || !await authority.verify(profile.uid,profile.accounts_authority))return null;
          } catch {
            if(account?.provider===ACCOUNTS_EXCHANGE_PROVIDER)throw Error("ACCOUNTS_SESSION_REJECTED");
            return null;
          }
        }
        const originalUserId=profile.uid;
        if (user) applyUserProfileToToken(token, user);

        const profileRefreshRequested =
          trigger === "update" ||
          (typeof session === "object" &&
            session !== null &&
            "refreshProfile" in session &&
            session.refreshProfile === true);

        if (profileRefreshRequested) {
          await refreshTokenProfileFromDatabase(
            options.prisma,
            token as SessionProfileToken,
          );
        }

        if(authority){
          // Profile refresh may never switch a central session to another UID.
          if(!account && profile.uid!==originalUserId)return null;
          // Check the final UID and proof immediately before issuing the JWT.
          // Returning null during credentials sign-in can still produce a success redirect.
          let active=false;
          try { active=await authority.verify(profile.uid,profile.accounts_authority); } catch { /* fail closed */ }
          if(!active){
            if(account?.provider===ACCOUNTS_EXCHANGE_PROVIDER)throw Error("ACCOUNTS_SESSION_REJECTED");
            return null;
          }
        }
        if (account?.provider === ACCOUNTS_EXCHANGE_PROVIDER) {
          const verified = options.verifiedAccountsIdentity?.();
          if (!verified || !user || user.id !== verified.id || profile.uid!==verified.id) throw Error("ACCOUNTS_SESSION_REJECTED");
          (token as SessionProfileToken).provider = verified.provider;
          if (verified.provider === "keycloak" && verified.keycloakIdToken) (token as SessionProfileToken).kc_id_token = verified.keycloakIdToken;
          else delete (token as SessionProfileToken).kc_id_token;
          return token;
        }
        if (options.accountsOAuthFlow && account && (account.provider === "google" || account.provider === "keycloak")) {
          const flow = options.accountsOAuthFlow();
          if (!flow) return null;
          (token as SessionProfileToken).accounts_flow = flow;
        }
        if (account?.provider) {
          (token as SessionProfileToken).provider = account.provider;
        }

        if (account?.provider === "keycloak" && account?.id_token) {
          (token as SessionProfileToken).kc_id_token = account.id_token;
        }

        return token;
      },

      async session({ session, token }) {
        if (session.user) {
          if ((token as SessionProfileToken).uid) {
            (session.user as any).id = (token as SessionProfileToken).uid as string;
          }

          session.user.name = token.name ?? null;
          session.user.email = token.email ?? session.user.email;
          session.user.image = token.picture ?? null;
        }

        return session;
      },
    },
  });
}
