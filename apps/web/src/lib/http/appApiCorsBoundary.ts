import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {ACCOUNTS_ENTRY_PATH, accountsEntryPostAllowed} from "./accountsEntryAdmission";
import {WEB_EXCHANGE_PATH} from "@zoeskoul/app-config/accounts";

import {
  appCorsPreflight,
  applyAppCorsHeaders,
  isAppOriginAllowed,
} from "@/lib/http/appCors";

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * Shared browser-app boundary for every Web-owned API route.
 *
 * Individual route handlers remain responsible for authentication,
 * authorization, validation, CSRF-sensitive mutation checks, and business
 * behavior. This boundary only standardizes trusted cross-application CORS
 * transport for Student, Teacher, and Admin browser applications.
 */
export function handleAppApiCorsBoundary(
  request: NextRequest,
): Response | null {
  if (!isApiPath(request.nextUrl.pathname)) {
    return null;
  }

  if (request.nextUrl.pathname === WEB_EXCHANGE_PATH) {
    const headers = {"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
    if (request.method !== "GET") return new Response(null,{status:405,headers:{...headers,Allow:"GET"}});
    const mode=request.headers.get("sec-fetch-mode");
    const dest=request.headers.get("sec-fetch-dest");
    if (request.headers.has("origin") || (mode && mode!=="navigate") || (dest && dest!=="document")) return new Response(null,{status:403,headers});
    return NextResponse.next({headers});
  }
  if (request.nextUrl.pathname === ACCOUNTS_ENTRY_PATH) {
    const headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"};
    if (request.method !== "POST") return new Response(null, {status: 405, headers: {...headers, Allow: "POST"}});
    if (!accountsEntryPostAllowed(request)) return new Response("Forbidden", {status: 403, headers});
    return NextResponse.next({headers});
  }

  if (request.method === "OPTIONS") {
    return appCorsPreflight(request);
  }

  if (!isAppOriginAllowed(request)) {
    return applyAppCorsHeaders(
      request,
      NextResponse.json(
        { error: "Forbidden" },
        { status: 403 },
      ),
    );
  }

  return applyAppCorsHeaders(
    request,
    NextResponse.next(),
  );
}
