import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  APP_PREFERENCES_EVENT,
  DEFAULT_APP_PREFERENCES,
  LEGACY_PREFERENCE_KEYS,
  PreferencesClientError,
  createPreferencesClient,
  normalizeAppPreferences,
  parseAppPreferencesPatch,
  inferAppLocale,
  resolveConcreteTheme,
  preferencesEqual,
  readBrowserPreferenceSnapshot,
  writeLegacyPreferences,
  writePreferenceSnapshotCookie,
  type AppPreferences,
  type AppPreferencesPatch,
} from "./index";

import {createPreferenceOperationQueue} from "./operationQueue";

export type AppPreferencesState = {
  preferences: AppPreferences;
  status: "loading" | "ready" | "error";
  authenticated: boolean | null;
  error: PreferencesClientError | null;
  updatePreferences: (patch: AppPreferencesPatch) => Promise<void>;
  revalidate: () => Promise<void>;
};

const PreferencesContext = createContext<AppPreferencesState | null>(null);

function browserSnapshot(initial?: AppPreferences): AppPreferences {
  if (typeof window === "undefined") {
    return initial ?? { ...DEFAULT_APP_PREFERENCES };
  }

  const inferredFallback = normalizeAppPreferences({
    ...(initial ?? DEFAULT_APP_PREFERENCES),
    locale: initial?.locale ?? inferAppLocale({
      languages: navigator.languages?.length
        ? navigator.languages
        : [navigator.language],
    }),
    theme: initial?.theme ?? DEFAULT_APP_PREFERENCES.theme,
  });

  let storage:Storage|undefined;
  try {storage=window.localStorage;} catch { /* Restricted browser storage. */ }
  const snapshot = readBrowserPreferenceSnapshot({
    cookie: document.cookie,
    storage,
    fallback: inferredFallback,
  });
  return snapshot;
}

function concreteBrowserTheme(
  current: AppPreferences["theme"],
): Exclude<AppPreferences["theme"], "system"> {
  if (current === "light" || current === "dark") return current;
  return resolveConcreteTheme(
    current,
    window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
  );
}

function persistCompatibility(preferences: AppPreferences): void {
  if (typeof window === "undefined") return;
  try {
    writeLegacyPreferences(window.localStorage, preferences);
  } catch {
    // Restricted storage must not block appearance updates.
  }

  const concreteTheme = concreteBrowserTheme(preferences.theme);
  document.documentElement.classList.toggle(
    "dark",
    concreteTheme === "dark",
  );
  document.documentElement.classList.toggle("light", concreteTheme === "light");
  document.documentElement.dataset.theme = concreteTheme;
  document.documentElement.style.colorScheme = concreteTheme;
  document.documentElement.lang = preferences.locale;

  document.documentElement.style.setProperty(
    "--app-font-size",
    `${preferences.fontSizePx}px`,
  );

  document.cookie =
    `NEXT_LOCALE=${preferences.locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export function AppPreferencesProvider(props: {
  apiOrigin: string;
  initialPreferences?: AppPreferences;
  children: ReactNode;
}) {
  const clientRef = useRef(createPreferencesClient({
    apiOrigin: props.apiOrigin,
  }));
  const [preferences, setPreferences] = useState<AppPreferences>(
    () => props.initialPreferences ?? browserSnapshot(),
  );
  const preferencesRef = useRef(preferences);
  const queueRef = useRef(createPreferenceOperationQueue());
  const pendingWrites = useRef(0);
  const authenticatedRef = useRef<boolean | null>(null);
  const [status, setStatus] = useState<AppPreferencesState["status"]>("loading");
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [error, setError] = useState<PreferencesClientError | null>(null);
  useEffect(()=>{
    const media=window.matchMedia?.("(prefers-color-scheme: dark)");
    const sync=()=>{if(preferencesRef.current.theme==="system")persistCompatibility(preferencesRef.current);};
    media?.addEventListener?.("change",sync);
    return ()=>media?.removeEventListener?.("change",sync);
  },[]);

  useEffect(() => {
    clientRef.current = createPreferencesClient({
      apiOrigin: props.apiOrigin,
    });
  }, [props.apiOrigin]);

  function commit(next: AppPreferences, mirror = false) {
    if (mirror) writePreferenceSnapshotCookie(next);
    preferencesRef.current = next;
    setPreferences(current => preferencesEqual(current,next)?current:next);
    persistCompatibility(next);
  }

  function commitResponse(response: Awaited<ReturnType<typeof clientRef.current.get>>, version:number) {
    authenticatedRef.current=response.authenticated;
    setAuthenticated(response.authenticated);
    if (!queueRef.current.isCurrent(version)) {
      // The API may have mirrored an older response into the shared cookie.
      // Restore the newest local intent before the next serialized request.
      writePreferenceSnapshotCookie(preferencesRef.current);
      return;
    }
    commit(response.preferences);
    setError(null);
    setStatus("ready");
  }

  async function revalidate() {
    const queue=queueRef.current;
    const version=queue.version();
    return queue.enqueue(async()=>{
      if(!queue.isCurrent(version))return;
      try {
        let response=await clientRef.current.get();
        if(!queue.isCurrent(version)){commitResponse(response,version);return;}
        if(response.authenticated&&response.source==="cookie") {
          response=await clientRef.current.patch(response.preferences);
        } else if(!response.authenticated&&response.source==="default"&&!preferencesEqual(preferencesRef.current,response.preferences)) {
          response=await clientRef.current.mirrorAnonymous(preferencesRef.current);
        }
        if(!queue.isCurrent(version)){commitResponse(response,version);return;}
        commitResponse(response,version);
      } catch(cause) {
        if(!queue.isCurrent(version))return;
        const nextError=cause instanceof PreferencesClientError?cause:new PreferencesClientError({message:cause instanceof Error?cause.message:"Preference request failed.",kind:"network"});
        setError(nextError);setStatus("error");
      }
    });
  }

  async function updatePreferences(patch: AppPreferencesPatch) {
    const parsed = parseAppPreferencesPatch(patch);
    if (!parsed.success) {
      const nextError = new PreferencesClientError({
        message: parsed.error,
        kind: "invalid_payload",
        payload: patch,
      });
      setError(nextError);
      setStatus("error");
      throw nextError;
    }

    const queue=queueRef.current;
    const version=queue.invalidate();
    const optimistic=normalizeAppPreferences({...preferencesRef.current,...parsed.data});
    commit(optimistic,true);
    setError(null);setStatus("ready");
    pendingWrites.current++;
    try {
      await queue.enqueue(async()=>{
        try {
          let response;
          try {
            response=authenticatedRef.current===false?await clientRef.current.mirrorAnonymous(optimistic):await clientRef.current.patch(parsed.data);
          } catch(cause) {
            if(!(cause instanceof PreferencesClientError&&cause.status===401))throw cause;
            response=await clientRef.current.mirrorAnonymous(optimistic);
          }
          commitResponse(response,version);
        } catch(failure) {
          const nextError=failure instanceof PreferencesClientError?failure:new PreferencesClientError({message:failure instanceof Error?failure.message:"Preference save failed.",kind:"network"});
          if(queue.isCurrent(version)){setError(nextError);setStatus("error");}
          throw nextError;
        }
      });
    } finally {pendingWrites.current--;}
  }

  // SSR and hydration use identical initial state; reconcile browser state before paint.
  useLayoutEffect(() => {
    commit(browserSnapshot(props.initialPreferences));
  }, []);

  useEffect(() => {
    void revalidate();
  }, [props.apiOrigin]);

  useEffect(() => {
    const handlePreferenceRequest = (event: Event) => {
      const parsed = parseAppPreferencesPatch(
        (event as CustomEvent<unknown>).detail,
      );
      if (parsed.success) {
        void updatePreferences(parsed.data).catch(() => undefined);
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (
        event.key &&
        !Object.values(LEGACY_PREFERENCE_KEYS).includes(
          event.key as (typeof LEGACY_PREFERENCE_KEYS)[keyof typeof LEGACY_PREFERENCE_KEYS],
        )
      ) {
        return;
      }

      try {
        if(pendingWrites.current>0)return;
        const next=browserSnapshot(preferencesRef.current);
        if(!preferencesEqual(next,preferencesRef.current)){
          queueRef.current.invalidate();
          commit(next);
          setStatus("ready");
        }
      } catch {
        // Keep the current in-memory preference in restricted contexts.
      }
    };

    window.addEventListener(APP_PREFERENCES_EVENT, handlePreferenceRequest);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(APP_PREFERENCES_EVENT, handlePreferenceRequest);
      window.removeEventListener("storage", handleStorage);
    };
  });

  return (
    <PreferencesContext.Provider
      value={{
        preferences,
        status,
        authenticated,
        error,
        updatePreferences,
        revalidate,
      }}
    >
      {props.children}
    </PreferencesContext.Provider>
  );
}

export function useAppPreferences(): AppPreferencesState {
  const value = useContext(PreferencesContext);
  if (!value) {
    throw new Error(
      "useAppPreferences must be used within AppPreferencesProvider.",
    );
  }
  return value;
}

export function useOptionalAppPreferences(): AppPreferencesState | null {
  return useContext(PreferencesContext);
}


export function useResolvedAppTheme(): Exclude<AppPreferences["theme"], "system"> {
  const { preferences } = useAppPreferences();
  const [systemDark, setSystemDark] = useState(false);

  useLayoutEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  return resolveConcreteTheme(preferences.theme, systemDark);
}
