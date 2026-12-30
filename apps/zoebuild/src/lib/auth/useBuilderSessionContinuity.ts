"use client";

import { useEffect, useState } from "react";
import { isAppSessionResponse, type AppSessionResponse } from "@zoeskoul/api-contracts";

export const SESSION_RENEW_INTERVAL_MS = 5 * 60 * 1000;
export const ZOEBUILD_SESSION_EXPIRED_EVENT = "zoebuild:session-expired";
export const ZOEBUILD_SESSION_RENEWED_EVENT = "zoebuild:session-renewed";

const listeners = new Set<(session: AppSessionResponse) => void>();
let renewal: Promise<AppSessionResponse | null> | null = null;
let nextRetryAt = 0;
let expiredConfirmed = false;

/** Share the central Accounts lease renewal across the heartbeat and protected
 * reads. Only a definitive 401 signals expiry. An outage leaves identity intact. */
export function renewBuilderSessionOnce(explicit = false): Promise<AppSessionResponse | null> {
  if (renewal) return renewal;
  if (window.location.pathname === "/auth/handoff/error" || Date.now() < nextRetryAt ||
      (expiredConfirmed && !explicit)) return Promise.resolve(null);
  renewal = (async (): Promise<AppSessionResponse | null> => {
    try {
      const response = await fetch("/api/auth/handoff/renew", {
        method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000),
      });
      let session: AppSessionResponse;
      if (response.status === 401) {
        expiredConfirmed = true;
        session = { authenticated: false, user: null, roles: [], capabilities: [], onboarding: null };
      } else {
        const payload: unknown = response.ok ? await response.json() : null;
        if (!isAppSessionResponse(payload) || !payload.authenticated) throw Error("Session unavailable");
        expiredConfirmed = false;
        session = payload;
      }
      nextRetryAt = 0;
      for (const update of listeners) update(session);
      window.dispatchEvent(new Event(session.authenticated ? ZOEBUILD_SESSION_RENEWED_EVENT :
        ZOEBUILD_SESSION_EXPIRED_EVENT));
      return session;
    } catch {
      nextRetryAt = Date.now() + 60_000;
      return null;
    }
  })().finally(() => { renewal = null; });
  return renewal;
}

export function useBuilderSessionContinuity(): AppSessionResponse | null {
  const [verifiedSession, setVerifiedSession] = useState<AppSessionResponse | null>(null);
  useEffect(() => {
    if (window.location.pathname === "/auth/handoff/error") return;
    const onFocus = () => { if (document.visibilityState === "visible") void renewBuilderSessionOnce(); };
    const tick = window.setInterval(onFocus, SESSION_RENEW_INTERVAL_MS);
    listeners.add(setVerifiedSession);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    onFocus();
    return () => {
      window.clearInterval(tick);
      listeners.delete(setVerifiedSession);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);
  return verifiedSession;
}
