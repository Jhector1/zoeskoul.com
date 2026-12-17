"use client";

import * as React from "react";
import { SessionProvider } from "next-auth/react";
import type { Session } from "next-auth";
import type { AppPreferences } from "@zoeskoul/preferences";
import {
    AppPreferencesProvider,
} from "@zoeskoul/preferences/react";

function isBenignMonacoCanceledError(reason: unknown) {
    const message = String((reason as any)?.message ?? reason ?? "");
    const name = String((reason as any)?.name ?? "");
    const stack = String((reason as any)?.stack ?? "");

    if (message !== "Canceled" && name !== "Canceled") {
        return false;
    }

    return (
        stack.includes("monaco-editor") ||
        stack.includes("editor.api") ||
        stack.includes("vs/editor") ||
        message === "Canceled"
    );
}

function MonacoCanceledErrorGuard() {
    React.useEffect(() => {
        const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
            if (isBenignMonacoCanceledError(event.reason)) {
                event.preventDefault();
            }
        };

        const handleError = (event: ErrorEvent) => {
            if (isBenignMonacoCanceledError(event.error ?? event.message)) {
                event.preventDefault();
            }
        };

        window.addEventListener("unhandledrejection", handleUnhandledRejection);
        window.addEventListener("error", handleError);

        return () => {
            window.removeEventListener("unhandledrejection", handleUnhandledRejection);
            window.removeEventListener("error", handleError);
        };
    }, []);

    return null;
}

export default function Providers({
                                      children,
                                      session,
                                      apiOrigin,
                                      initialPreferences,
                                  }: {
    children: React.ReactNode;
    session?: Session | null;
    apiOrigin: string;
    initialPreferences: AppPreferences;
}) {
    return (
        <SessionProvider session={session}>
            <AppPreferencesProvider
                apiOrigin={apiOrigin}
                initialPreferences={initialPreferences}
            >
                    <MonacoCanceledErrorGuard />
                    {children}
            </AppPreferencesProvider>
        </SessionProvider>
    );
}
