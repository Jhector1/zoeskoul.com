// src/lib/security/ratelimit.ts
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

import { inMemoryRateLimit } from "./inMemoryRateLimit";

type LimitResult =
    | { ok: true; limit: number; remaining: number; resetMs: number }
    | { ok: false; limit: number; remaining: number; resetMs: number };

function mustGet(name: string) {
    const v = process.env[name];
    if (!v) throw new Error(`Missing env var: ${name}`);
    return v;
}

// Singleton (module-level) clients
const ratelimitCache = new Map<string, Ratelimit>();
const warnedDevelopmentFallbacks = new Set<string>();

type RateLimitConfig = {
    bucket: string;
    limit: number;
    window: `${number} s` | `${number} m` | `${number} h`;
};

const DEFAULT_CONFIG: RateLimitConfig = {
    bucket: "default",
    limit: 120,
    window: "60 s",
};

// Only the isolated Payments runtime uses the operator-pinned relay. Other
// consumers keep their existing Redis configuration and cache semantics.
async function paymentOrigin(url: string, token: string) {
    const pin = mustGet("PAYMENT_UPSTASH_ORIGIN_SHA256");
    if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.upstash\.io$/.test(url) ||
        new URL(url).origin !== url || !/^[a-f0-9]{64}$/.test(pin) ||
        !/^[!-~]+$/.test(token) || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
        throw new Error("PAYMENT_LIMITER_CONFIGURATION");
    }
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
    const actual = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
    if (actual !== pin) throw new Error("PAYMENT_LIMITER_ORIGIN");
}

async function getRatelimit(config: RateLimitConfig, canonical: boolean): Promise<Ratelimit> {
    const cacheKey = `${config.bucket}:${config.limit}:${config.window}`;
    const cached = !canonical && ratelimitCache.get(cacheKey);
    if (cached) return cached;

    // Fail-closed in production: no Redis env => no API access (safer than “no limits”)
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (process.env.NODE_ENV === "production") {
        // Throw if missing
        mustGet("UPSTASH_REDIS_REST_URL");
        mustGet("UPSTASH_REDIS_REST_TOKEN");
    }

    if (!url || !token) {
        // dev fallback: no limiter (or you can add in-memory here if you want)
        // Returning a dummy limiter is dangerous in prod, so we already throw above.
        throw new Error(
            "Rate limiter not configured (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).",
        );
    }

    if (canonical) await paymentOrigin(url, token);
    const redis = new Redis({
        url, token,
        ...(canonical ? { retry: false as const, signal: () => AbortSignal.timeout(3000) } : {}),
    });

    const limiter = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(config.limit, config.window),
        analytics: true,
        ...(canonical ? { ephemeralCache: false as const, timeout: 2500 } : {}),
        prefix: `learnoir:rl:${config.bucket}`,
    });

    if (!canonical) ratelimitCache.set(cacheKey, limiter);
    return limiter;
}

function developmentFallbackWarning(
    config: RateLimitConfig,
    error: unknown,
): void {
    const warningKey = [
        config.bucket,
        config.limit,
        config.window,
    ].join(":");

    if (warnedDevelopmentFallbacks.has(warningKey)) {
        return;
    }

    warnedDevelopmentFallbacks.add(warningKey);

    console.warn(
        "[ratelimit] remote limiter unavailable; using process-local development fallback",
        {
            bucket: config.bucket,
            limit: config.limit,
            window: config.window,
            error:
                error instanceof Error
                    ? error.message
                    : String(error),
        },
    );
}

export async function rateLimit(
    key: string,
    config?: Partial<RateLimitConfig>,
): Promise<LimitResult> {
    const mergedConfig: RateLimitConfig = {
        ...DEFAULT_CONFIG,
        ...(config ?? {}),
        bucket: config?.bucket ?? DEFAULT_CONFIG.bucket,
        limit: config?.limit ?? DEFAULT_CONFIG.limit,
        window: config?.window ?? DEFAULT_CONFIG.window,
    };

    const canonical = process.env.PAYMENT_RUNTIME === "canonical";
    try {
        const rl = await getRatelimit(mergedConfig, canonical);
        const out = await rl.limit(key);
        // @upstash/ratelimit resolves a timeout as success. A financial
        // admission must have a real sliding-window decision from Redis.
        if (canonical && (out.reason === "timeout" || typeof out.success !== "boolean" ||
            out.limit !== mergedConfig.limit || !Number.isSafeInteger(out.remaining) ||
            out.remaining < 0 || out.remaining >= out.limit ||
            !Number.isSafeInteger(out.reset) || out.reset <= 0)) {
            throw new Error("PAYMENT_LIMITER_UNAVAILABLE");
        }

        return {
            ok: out.success,
            limit: out.limit,
            remaining: out.remaining,
            resetMs: out.reset, // epoch ms when window resets
        };
    } catch (error) {
        if (canonical || process.env.NODE_ENV === "production") {
            throw error;
        }

        developmentFallbackWarning(mergedConfig, error);

        return inMemoryRateLimit(
            key,
            mergedConfig,
        );
    }
}
