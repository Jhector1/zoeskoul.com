import {
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  AuthClientError,
  createAuthClient,
  type AppSessionResponse,
} from "./index";

export type AppSessionLoadState =
  | {
      status: "loading";
      session: null;
      error: null;
    }
  | {
      status: "authenticated";
      session: Extract<
        AppSessionResponse,
        { authenticated: true }
      >;
      error: null;
    }
  | {
      status: "unauthenticated";
      session: Extract<
        AppSessionResponse,
        { authenticated: false }
      >;
      error: null;
    }
  | {
      status: "error";
      session: null;
      error: {
        message: string;
        kind:
          | "http"
          | "network"
          | "invalid_json"
          | "invalid_payload";
        status?: number;
      };
    };

export function useAppSession(args: {
  apiOrigin: string;
}): AppSessionLoadState {
  const client = useMemo(
    () => createAuthClient({ apiOrigin: args.apiOrigin }),
    [args.apiOrigin],
  );

  const [state, setState] = useState<AppSessionLoadState>({
    status: "loading",
    session: null,
    error: null,
  });

  useEffect(() => {
    let controller: AbortController | null = null;
    let disposed = false;

    setState({
      status: "loading",
      session: null,
      error: null,
    });

    function refresh() {
      if (disposed || controller) return;
      const active = new AbortController();
      controller = active;
      void client
      .fetchSession(active.signal)
      .then((session) => {
        if (disposed || active.signal.aborted) return;

        if (session.authenticated) {
          setState({
            status: "authenticated",
            session,
            error: null,
          });
          return;
        }

        setState({
          status: "unauthenticated",
          session,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (disposed || active.signal.aborted) return;

        setState({
          status: "error",
          session: null,
          error:
            error instanceof AuthClientError
              ? {
                  message: error.message,
                  kind: error.kind,
                  status: error.status,
                }
              : {
                  message:
                    error instanceof Error
                      ? error.message
                      : "The session request failed.",
                  kind: "network",
                },
        });
      }).finally(() => { if (controller === active) controller = null; });
    }
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      controller?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [client]);

  return state;
}
