export const APP_THEMES = ["light", "dark", "system"] as const;
export const APP_LOCALES = ["en", "fr", "ht"] as const;
export const APP_FONT_SIZE_OPTIONS = [14, 16, 20, 24] as const;

export const APP_PREFERENCES_COOKIE_NAME = "zoeskoul.preferences";
export const APP_PREFERENCES_COOKIE_VERSION = 2;
export const APP_PREFERENCES_EVENT = "zoeskoul:preferences-update";

export const LEGACY_PREFERENCE_KEYS = {
  locale: "learnoir:locale",
  theme: "zoeskoul-theme",
  fontSizePx: "APP_FONT_SIZE_PX",
  sound: "learnoir.sfx",
} as const;

export type AppTheme = (typeof APP_THEMES)[number];
export type AppLocale = (typeof APP_LOCALES)[number];
export type AppFontSizePx = (typeof APP_FONT_SIZE_OPTIONS)[number];

export type AppPreferences = {
  locale: AppLocale;
  theme: AppTheme;
  fontSizePx: AppFontSizePx;
  soundEnabled: boolean;
  languageAudioAutoPlay: boolean;
};

export type AppPreferencesPatch = Partial<AppPreferences>;

export type AppPreferencesResponse = {
  authenticated: boolean;
  preferences: AppPreferences;
  source: "database" | "cookie" | "default";
};

export const DEFAULT_APP_PREFERENCES: Readonly<AppPreferences> = {
  locale: "en",
  theme: "system",
  fontSizePx: 16,
  soundEnabled: true,
  languageAudioAutoPlay: false,
};

export function isAppTheme(value: unknown): value is AppTheme {
  return typeof value === "string" &&
    APP_THEMES.includes(value as AppTheme);
}

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === "string" &&
    APP_LOCALES.includes(value as AppLocale);
}

export function isAppFontSizePx(value: unknown): value is AppFontSizePx {
  return typeof value === "number" &&
    APP_FONT_SIZE_OPTIONS.includes(value as AppFontSizePx);
}

export function normalizeLocale(
  value: unknown,
  fallback: AppLocale = DEFAULT_APP_PREFERENCES.locale,
): AppLocale {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim().toLowerCase();
  return isAppLocale(normalized) ? normalized : fallback;
}

export function languageTagToAppLocale(value: unknown): AppLocale | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return null;
  const base = normalized.split("-", 1)[0];
  return isAppLocale(base) ? base : null;
}

export function parseAcceptLanguage(value: string | null | undefined): string[] {
  if (!value) return [];

  return value
    .split(",")
    .map((part, index) => {
      const [tagPart, ...params] = part.trim().split(";");
      let quality = 1;
      for (const param of params) {
        const match = /^q\s*=\s*(0(?:\.\d+)?|1(?:\.0+)?)$/i.exec(param.trim());
        if (match) quality = Number(match[1]);
      }
      return {
        tag: tagPart?.trim() ?? "",
        quality,
        index,
      };
    })
    .filter((entry) => entry.tag && entry.quality > 0)
    .sort((left, right) =>
      right.quality - left.quality || left.index - right.index)
    .map((entry) => entry.tag);
}

export function inferAppLocale(args: {
  languages?: readonly string[] | null;
  country?: string | null;
  fallback?: AppLocale;
}): AppLocale {
  for (const language of args.languages ?? []) {
    const locale = languageTagToAppLocale(language);
    if (locale) return locale;
  }

  const country = String(args.country ?? "").trim().toUpperCase();
  if (country === "HT") return "ht";
  if (country === "FR" || country === "MC") return "fr";

  return args.fallback ?? DEFAULT_APP_PREFERENCES.locale;
}

export function resolveInitialAppLocale(args: {
  savedLocale?: unknown;
  languages?: readonly string[] | null;
  country?: string | null;
  fallback?: AppLocale;
}): AppLocale {
  if (isAppLocale(args.savedLocale)) {
    return args.savedLocale;
  }

  return inferAppLocale({
    languages: args.languages,
    country: args.country,
    fallback: args.fallback,
  });
}

export function resolveConcreteTheme(
  value: AppTheme,
  prefersDark: boolean,
): Exclude<AppTheme, "system"> {
  if (value === "dark") return "dark";
  if (value === "light") return "light";
  return prefersDark ? "dark" : "light";
}

export function normalizeTheme(
  value: unknown,
  fallback: AppTheme = DEFAULT_APP_PREFERENCES.theme,
): AppTheme {
  return isAppTheme(value) ? value : fallback;
}

export function normalizeFontSizePx(
  value: unknown,
  fallback: AppFontSizePx = DEFAULT_APP_PREFERENCES.fontSizePx,
): AppFontSizePx {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value <= 14) return 14;
  if (value <= 16) return 16;
  if (value <= 20) return 20;
  return 24;
}

export function normalizeAppPreferences(
  value: unknown,
  fallback: AppPreferences = { ...DEFAULT_APP_PREFERENCES },
): AppPreferences {
  const candidate =
    typeof value === "object" && value !== null
      ? value as Record<string, unknown>
      : {};

  return {
    locale: normalizeLocale(candidate.locale, fallback.locale),
    theme: normalizeTheme(candidate.theme, fallback.theme),
    fontSizePx: normalizeFontSizePx(
      candidate.fontSizePx,
      fallback.fontSizePx,
    ),
    soundEnabled:
      typeof candidate.soundEnabled === "boolean"
        ? candidate.soundEnabled
        : fallback.soundEnabled,
    languageAudioAutoPlay:
      typeof candidate.languageAudioAutoPlay === "boolean"
        ? candidate.languageAudioAutoPlay
        : fallback.languageAudioAutoPlay,
  };
}

export function isAppPreferences(value: unknown): value is AppPreferences {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;

  return (
    Object.keys(candidate).length === 5 &&
    Object.keys(candidate).every((key) =>
      [
        "locale",
        "theme",
        "fontSizePx",
        "soundEnabled",
        "languageAudioAutoPlay",
      ].includes(key)) &&
    isAppLocale(candidate.locale) &&
    isAppTheme(candidate.theme) &&
    isAppFontSizePx(candidate.fontSizePx) &&
    typeof candidate.soundEnabled === "boolean" &&
    typeof candidate.languageAudioAutoPlay === "boolean"
  );
}

export function parseAppPreferencesPatch(
  value: unknown,
):
  | { success: true; data: AppPreferencesPatch }
  | { success: false; error: string } {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    return {
      success: false,
      error: "Preferences must be an object.",
    };
  }

  const candidate = value as Record<string, unknown>;

  const allowed = new Set([
    "locale",
    "theme",
    "fontSizePx",
    "soundEnabled",
    "languageAudioAutoPlay",
  ]);

  const unknownKey = Object.keys(candidate).find(
    (key) => !allowed.has(key),
  );

  if (unknownKey) {
    return {
      success: false,
      error: `Unknown preference field: ${unknownKey}.`,
    };
  }

  if (Object.keys(candidate).length === 0) {
    return {
      success: false,
      error: "At least one preference is required.",
    };
  }

  if (
    "locale" in candidate &&
    !isAppLocale(candidate.locale)
  ) {
    return {
      success: false,
      error: "Invalid locale.",
    };
  }

  if (
    "theme" in candidate &&
    !isAppTheme(candidate.theme)
  ) {
    return {
      success: false,
      error: "Invalid theme.",
    };
  }

  if (
    "fontSizePx" in candidate &&
    !isAppFontSizePx(candidate.fontSizePx)
  ) {
    return {
      success: false,
      error: "Invalid font size.",
    };
  }

  if (
    "soundEnabled" in candidate &&
    typeof candidate.soundEnabled !== "boolean"
  ) {
    return {
      success: false,
      error: "Invalid sound preference.",
    };
  }

  if (
    "languageAudioAutoPlay" in candidate &&
    typeof candidate.languageAudioAutoPlay !== "boolean"
  ) {
    return {
      success: false,
      error: "Invalid language audio auto-listen preference.",
    };
  }

  return {
    success: true,
    data: candidate as AppPreferencesPatch,
  };
}

export function preferencesEqual(
  left: AppPreferences,
  right: AppPreferences,
): boolean {
  return (
    left.locale === right.locale &&
    left.theme === right.theme &&
    left.fontSizePx === right.fontSizePx &&
    left.soundEnabled === right.soundEnabled &&
    left.languageAudioAutoPlay ===
      right.languageAudioAutoPlay
  );
}

const THEME_CODES: Record<AppTheme, string> = {
  light: "l",
  dark: "d",
  system: "s",
};

const THEMES_BY_CODE: Record<string, AppTheme | undefined> = {
  l: "light",
  d: "dark",
  s: "system",
};

export function serializePreferencesCookieValue(
  preferences: AppPreferences,
): string {
  return [
    `v${APP_PREFERENCES_COOKIE_VERSION}`,
    preferences.locale,
    THEME_CODES[preferences.theme],
    preferences.fontSizePx,
    preferences.soundEnabled ? "1" : "0",
    preferences.languageAudioAutoPlay ? "1" : "0",
  ].join(".");
}

export function parsePreferencesCookieValue(
  value: string | null | undefined,
): AppPreferences | null {
  if (!value) return null;

  let decoded: string;

  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }

  const parts = decoded.split(".");
  const version = parts[0];

  let locale: string | undefined;
  let themeCode: string | undefined;
  let fontSize: string | undefined;
  let sound: string | undefined;
  let languageAudioAutoPlay = "0";

  if (version === "v1" && parts.length === 5) {
    [, locale, themeCode, fontSize, sound] = parts;
  } else if (
    version === `v${APP_PREFERENCES_COOKIE_VERSION}` &&
    parts.length === 6
  ) {
    [
      ,
      locale,
      themeCode,
      fontSize,
      sound,
      languageAudioAutoPlay,
    ] = parts;
  } else {
    return null;
  }

  const theme = THEMES_BY_CODE[themeCode ?? ""];
  const parsedFontSize = Number(fontSize);

  const parsedSound =
    sound === "1"
      ? true
      : sound === "0"
        ? false
        : null;

  const parsedLanguageAudioAutoPlay =
    languageAudioAutoPlay === "1"
      ? true
      : languageAudioAutoPlay === "0"
        ? false
        : null;

  if (
    !isAppLocale(locale) ||
    !theme ||
    !isAppFontSizePx(parsedFontSize) ||
    parsedSound === null ||
    parsedLanguageAudioAutoPlay === null
  ) {
    return null;
  }

  return {
    locale,
    theme,
    fontSizePx: parsedFontSize,
    soundEnabled: parsedSound,
    languageAudioAutoPlay:
      parsedLanguageAudioAutoPlay,
  };
}

export function readPreferencesCookie(
  cookieHeader: string | null | undefined,
): AppPreferences | null {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== APP_PREFERENCES_COOKIE_NAME) continue;
    return parsePreferencesCookieValue(part.slice(separator + 1).trim());
  }

  return null;
}

export type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export function readLocalPreferences(
  storage: Pick<Storage, "getItem">,
  fallback: AppPreferences = { ...DEFAULT_APP_PREFERENCES },
): AppPreferences {
  let soundEnabled: unknown;

  try {
    const rawSound = storage.getItem(LEGACY_PREFERENCE_KEYS.sound);
    if (rawSound) {
      const parsed = JSON.parse(rawSound) as unknown;
      if (typeof parsed === "object" && parsed !== null) {
        soundEnabled = (parsed as Record<string, unknown>).enabled;
      }
    }
  } catch {
    soundEnabled = undefined;
  }

  const rawFontSize = storage.getItem(LEGACY_PREFERENCE_KEYS.fontSizePx);

  return normalizeAppPreferences(
    {
      locale: storage.getItem(LEGACY_PREFERENCE_KEYS.locale),
      theme: storage.getItem(LEGACY_PREFERENCE_KEYS.theme),
      fontSizePx: rawFontSize === null ? undefined : Number(rawFontSize),
      soundEnabled,
    },
    fallback,
  );
}

export function readBrowserPreferenceSnapshot(args: {
  cookie?: string | null;
  storage?: Pick<Storage, "getItem"> | null;
  fallback?: AppPreferences;
}): AppPreferences {
  const fallback = args.fallback ?? { ...DEFAULT_APP_PREFERENCES };
  const cookiePreferences = readPreferencesCookie(args.cookie);
  if (cookiePreferences) return cookiePreferences;
  if (!args.storage) return fallback;

  try {
    return readLocalPreferences(args.storage, fallback);
  } catch {
    return fallback;
  }
}

export function writeLegacyPreferences(
  storage: PreferenceStorage,
  preferences: AppPreferences,
): void {
  storage.setItem(LEGACY_PREFERENCE_KEYS.locale, preferences.locale);
  storage.setItem(LEGACY_PREFERENCE_KEYS.theme, preferences.theme);
  storage.setItem(
    LEGACY_PREFERENCE_KEYS.fontSizePx,
    String(preferences.fontSizePx),
  );

  let volume = 0.7;
  try {
    const current = storage.getItem(LEGACY_PREFERENCE_KEYS.sound);
    const parsed = current ? JSON.parse(current) as unknown : null;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Record<string, unknown>).volume === "number"
    ) {
      volume = Math.max(
        0,
        Math.min(1, (parsed as Record<string, number>).volume),
      );
    }
  } catch {
    volume = 0.7;
  }

  storage.setItem(
    LEGACY_PREFERENCE_KEYS.sound,
    JSON.stringify({ enabled: preferences.soundEnabled, volume }),
  );
}

export function isAppPreferencesResponse(
  value: unknown,
): value is AppPreferencesResponse {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    Object.keys(candidate).length === 3 &&
    Object.keys(candidate).every((key) =>
      ["authenticated", "preferences", "source"].includes(key)) &&
    typeof candidate.authenticated === "boolean" &&
    ["database", "cookie", "default"].includes(String(candidate.source)) &&
    isAppPreferences(candidate.preferences)
  );
}

export class PreferencesClientError extends Error {
  readonly kind: "http" | "network" | "invalid_json" | "invalid_payload";
  readonly status?: number;
  readonly payload?: unknown;

  constructor(args: {
    message: string;
    kind: "http" | "network" | "invalid_json" | "invalid_payload";
    status?: number;
    payload?: unknown;
  }) {
    super(args.message);
    this.name = "PreferencesClientError";
    this.kind = args.kind;
    this.status = args.status;
    this.payload = args.payload;
  }
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PreferencesClientError({
      message: "The preferences response was not valid JSON.",
      kind: "invalid_json",
      status: response.status,
      payload: text,
    });
  }
}

export function createPreferencesClient(options: {
  apiOrigin: string;
  fetchImpl?: typeof globalThis.fetch;
}) {
  const origin = new URL(options.apiOrigin).origin;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  async function request(
    method: "GET" | "PATCH" | "POST",
    preferences?: AppPreferencesPatch | AppPreferences,
    signal?: AbortSignal,
  ): Promise<AppPreferencesResponse> {
    let response: Response;
    try {
      response = await fetchImpl(
        new URL("/api/app-preferences", origin),
        {
          method,
          cache: "no-store",
          credentials: "include",
          headers: {
            Accept: "application/json",
            ...(preferences ? { "Content-Type": "application/json" } : {}),
          },
          body: preferences ? JSON.stringify(preferences) : undefined,
          signal,
        },
      );
    } catch (error) {
      throw new PreferencesClientError({
        message: error instanceof Error ? error.message : "Preference request failed.",
        kind: "network",
      });
    }

    let payload: unknown;
    try {
      payload = await readJsonResponse(response);
    } catch (error) {
      if (error instanceof PreferencesClientError && !response.ok) {
        throw new PreferencesClientError({
          message: `API request failed with status ${response.status}.`,
          kind: "http",
          status: response.status,
          payload: error.payload,
        });
      }
      throw error;
    }

    if (!response.ok) {
      const message =
        typeof payload === "object" &&
        payload !== null &&
        typeof (payload as Record<string, unknown>).error === "string"
          ? String((payload as Record<string, unknown>).error)
          : `API request failed with status ${response.status}.`;
      throw new PreferencesClientError({
        message,
        kind: "http",
        status: response.status,
        payload,
      });
    }

    if (!isAppPreferencesResponse(payload)) {
      throw new PreferencesClientError({
        message: "The preferences response was invalid.",
        kind: "invalid_payload",
        payload,
      });
    }

    return payload;
  }

  return {
    get: (signal?: AbortSignal) => request("GET", undefined, signal),
    patch: (patch: AppPreferencesPatch, signal?: AbortSignal) =>
      request("PATCH", patch, signal),
    mirrorAnonymous: (preferences: AppPreferences, signal?: AbortSignal) =>
      request("POST", preferences, signal),
  };
}

export function requestAppPreferencesUpdate(
  patch: AppPreferencesPatch,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(APP_PREFERENCES_EVENT, { detail: patch }),
  );
}

/**
 * Persist a user-selected application locale across legacy browser storage,
 * the Next locale cookie, and the shared preference event channel.
 */
export function persistLocale(nextLocale: string) {
  const locale = normalizeLocale(nextLocale);
  try {
    localStorage.setItem(LEGACY_PREFERENCE_KEYS.locale, locale);
  } catch {
    // Browser storage can be unavailable; the cookie/event path still persists the locale.
  }
  document.cookie =
    `NEXT_LOCALE=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
  requestAppPreferencesUpdate({ locale });
}

/** Before CSS/React paints, apply the same non-sensitive shared preference snapshot. */
export function preferenceAppearanceScript(): string {
  const cookie=JSON.stringify(APP_PREFERENCES_COOKIE_NAME);
  const storage=JSON.stringify(LEGACY_PREFERENCE_KEYS.theme);
  return `(()=>{try{const root=document.documentElement;let theme=null;const part=document.cookie.split(';').map(v=>v.trim()).find(v=>v.startsWith(${cookie}+'='));if(part){try{const value=decodeURIComponent(part.slice(${cookie}.length+1));const match=/^(?:v1\\.(?:en|fr|ht)\\.([lds])\\.(?:14|16|20|24)\\.[01]|v2\\.(?:en|fr|ht)\\.([lds])\\.(?:14|16|20|24)\\.[01]\\.[01])$/.exec(value);if(match)theme={l:'light',d:'dark',s:'system'}[match[1]||match[2]];}catch{}}if(!theme){try{const saved=localStorage.getItem(${storage});if(saved==='light'||saved==='dark'||saved==='system')theme=saved;}catch{}}theme=theme||root.dataset.theme||'system';const dark=theme==='dark'||(theme==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);root.classList.toggle('dark',dark);root.classList.toggle('light',!dark);root.dataset.theme=dark?'dark':'light';root.style.colorScheme=root.dataset.theme;}catch{}})();`;
}

/** Mirror only explicit local intent, using exactly the API cookie scope. */
export function writePreferenceSnapshotCookie(preferences:AppPreferences, doc:Document=document, location:Location=window.location):void {
  const shared=location.hostname==="zoeskoul.com"||location.hostname.endsWith(".zoeskoul.com");
  const attributes=`Path=/; Max-Age=31536000; SameSite=Lax${shared?"; Domain=zoeskoul.com; Secure":""}`;
  try { doc.cookie=`${APP_PREFERENCES_COOKIE_NAME}=${serializePreferencesCookieValue(preferences)}; ${attributes}`; } catch { /* Restricted cookie access must not prevent local appearance changes. */ }
}
