import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { requireCanonicalDatabaseUrl } from "./databaseUrl.js";

type PrismaPgPool = ConstructorParameters<typeof PrismaPg>[0];

const globalForPrisma = globalThis as unknown as {
    prisma?: PrismaClient;
    prismaPgPool?: PrismaPgPool;
};

function createPrismaClient() {
    const pool =
        globalForPrisma.prismaPgPool ??
        // `pg` and `@prisma/adapter-pg` can resolve different `@types/pg` versions.
        // Cast to the adapter's accepted pool type to avoid a types-only mismatch.
        (new Pool({
            connectionString: requireCanonicalDatabaseUrl(),
            // One capped tenant login is shared by this tenant's web and worker
            // processes only. Release idle slots quickly between bounded batches.
            ...(process.env.NODE_ENV === "production" && process.env.ZOEMAIL_PRODUCTION_ENABLED === "1" &&
                process.env.ZOEMAIL_RUNTIME_LOGIN ? {
                    max: process.env.ZOEMAIL_LANE ? 1 : 2,
                    connectionTimeoutMillis: 5000, idleTimeoutMillis: 3000,
                } : {}),
        }) as unknown as PrismaPgPool);

    if (process.env.NODE_ENV !== "production") {
        globalForPrisma.prismaPgPool = pool;
    }

    return new PrismaClient({
        adapter: new PrismaPg(pool),
        log:
            process.env.PRISMA_QUERY_LOG === "true"
                ? ["query", "error", "warn"]
                : ["error", "warn"],
    });
}

export function getPrismaClient() {
    if (!globalForPrisma.prisma) {
        globalForPrisma.prisma = createPrismaClient();
    }

    return globalForPrisma.prisma;
}

/**
 * Lazy Prisma proxy.
 *
 * This prevents Next build from failing just because a module imports `prisma`.
 * The real PrismaClient is created only when code actually accesses
 * `prisma.user`, `prisma.learnerProgress`, etc.
 */
export const prisma = new Proxy({} as PrismaClient, {
    get(_target, prop, receiver) {
        return Reflect.get(getPrismaClient(), prop, receiver);
    },
}) as PrismaClient;

export { Prisma };
export {
    CodeProjectRole,
    CodeProjectScopeKind,
    CodeProjectVisibility,
    FeatureKey,
    PracticeDifficulty,
    PracticeKind,
    PracticePurpose,
    PracticeSessionStatus,
    StripeSubscriptionStatus,
    UserRole,
    XpSourceType,
} from "@prisma/client";
export type { PrismaClient };

export type {
    BuildCustomDomain,
    User,
    LearnerProgress,
    DailyLearningStat,
    XpEvent,
    ReviewProgress,
    PracticeSession,
    PracticeAttempt,
    PracticeCatalog,
    PracticeSubject,
    PracticeModule,
    PracticeTopic,
    SubjectEnrollment,
    CourseCertificate,
} from "@prisma/client";

// A separate restricted pool for the existing private authority process.
// Never inherit a host, options, or a login from a request.
export function createHostingJournalClient() {
    const url = new URL(requireCanonicalDatabaseUrl());
    const password = process.env.ZOEHOSTING_JOURNAL_PASSWORD;
    if (url.protocol !== "postgresql:" || url.username !== "zoeskoul_app" ||
        url.hash || !password || password.length < 24) throw Error("HOSTING_JOURNAL_CONFIG");
    for (const [key,value] of url.searchParams) {
        if (url.searchParams.getAll(key).length !== 1 ||
            !(key === "schema" && value === "public" ||
              key === "sslmode" && ["disable","require","verify-ca","verify-full"].includes(value))) {
            throw Error("HOSTING_JOURNAL_CONFIG");
        }
    }
    url.username = "zoehosting_worker";
    url.password = encodeURIComponent(password);
    return new PrismaClient({adapter: new PrismaPg({
        connectionString: url.href, max: 3, connectionTimeoutMillis: 5000,
    }), log: []});
}
