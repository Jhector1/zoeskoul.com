"use client";
import React, {useState,useRef,useEffect} from "react";
import {createPortal} from "react-dom";
import {normalizeFontSizePx,type AppFontSizePx} from "@zoeskoul/preferences";
import {useAppPreferences} from "@zoeskoul/preferences/react";
import clsx from "clsx";
import {twMerge} from "tailwind-merge";
import {ThemeToggle} from "./ThemeToggle";
const cn=(...values: import("clsx").ClassValue[])=>twMerge(clsx(values));

function clampFontPx(x: number) {
  return normalizeFontSizePx(x);
}

function applyBaseFontSize(px: number) {
  if (typeof document === "undefined") return;

  const next = clampFontPx(px);
  document.documentElement.style.setProperty("--app-font-size", `${next}px`);
}

function FontSizePicker(props: {
  value: number;
  onChange: (px: number) => void;
  labels: { small: string; normal: string; large: string; extraLarge: string};
}) {
  const { value, onChange, labels } = props;

  const items: Array<{ px: AppFontSizePx; label: string }> = [
    { px: 14, label: labels.small },
      { px: 16, label: labels.normal },
    { px: 20, label: labels.large },
    { px: 24, label: labels.extraLarge },
  ];

  return (
      <div
          role="radiogroup"
          aria-label="Font size"
          className="grid w-full grid-cols-4 gap-1 rounded-lg border border-neutral-200 bg-white p-1 dark:border-white/10 dark:bg-white/[0.04]"
      >
        {items.map((it) => {
          const active = it.px === value;

          return (
              <button
                  key={it.px}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onChange(it.px)}
                  className={cn(
                      "rounded-md px-2 py-2 text-[11px] font-medium transition-colors",
                      "focus:outline-none focus:ring-2 focus:ring-neutral-400/30 dark:focus:ring-white/20",
                      active
                          ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                          : "text-neutral-700 hover:bg-neutral-100 dark:text-white/70 dark:hover:bg-white/[0.08]",
                  )}
              >
                {it.label}
              </button>
          );
        })}
      </div>
  );
}

export function SettingsMenuChrome({t, localeControl, themeControl, soundControl, compact=false}: {
  t: (key: string) => string;
  localeControl: React.ReactNode;
  themeControl?: React.ReactNode;
  soundControl?: React.ReactNode;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [menuPosition, setMenuPosition] = useState({
    top: 68,
    right: 12,
    desktop: false,
  });
  const { preferences, updatePreferences } = useAppPreferences();
  const fontPx = preferences.fontSizePx;

  React.useLayoutEffect(() => {
    applyBaseFontSize(fontPx);
  }, [fontPx]);

  React.useLayoutEffect(() => {
    if (!open) return;

    const updateMenuPosition = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;

      const desktop = window.matchMedia("(min-width: 768px)").matches;
      setMenuPosition({
        top: Math.max(12, rect.bottom + 8),
        right: Math.max(12, window.innerWidth - rect.right),
        desktop,
      });
    };

    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);

    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [open]);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-modal-root="true"]')) return;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && open) { setOpen(false); buttonRef.current?.focus(); }
    }

    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const menu = open && typeof document !== "undefined"
    ? createPortal(
        <>
          <div
              className="fixed inset-0 z-[9998] bg-black/20 md:hidden"
              onClick={() => setOpen(false)}
              aria-hidden="true"
          />

          <div
              ref={panelRef}
              role="dialog"
              aria-label={t("settings")}
              className={cn(
                  "fixed z-[9999] overflow-y-auto border border-neutral-200 bg-white dark:border-white/10 dark:bg-neutral-950",
                  compact ? "rounded-lg shadow-lg" : "rounded-xl shadow-xl",
                  menuPosition.desktop
                      ? compact ? "w-[20rem]" : "w-[24rem]"
                      : "left-3 right-3",
              )}
              style={{
                top: menuPosition.top,
                right: menuPosition.desktop ? menuPosition.right : undefined,
                maxHeight: `calc(100dvh - ${menuPosition.top + 12}px)`,
              }}
          >
            <div className="border-b border-neutral-200 px-4 py-3 dark:border-white/10">
              <div className="text-sm font-semibold text-neutral-900 dark:text-white">
                {t("settings")}
              </div>
              <div className="mt-0.5 text-xs text-neutral-600 dark:text-white/60">
                {t("settingsSubtitle")}
              </div>
            </div>

            <div className={cn("grid p-3",compact?"gap-2":"gap-3")}>
              <div className="ui-surface-muted p-3">
                <div className="ui-kicker">{t("theme")}</div>
                <div className="mt-2 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                  <div className="text-xs text-neutral-600 dark:text-white/60">
                    {t("themeHint")}
                  </div>
                  <div className="shrink-0">
                    {themeControl ?? <ThemeToggle compact />}
                  </div>
                </div>
              </div>

              <div className="ui-surface-muted p-3">
                <div className="ui-kicker">{t("fontSize")}</div>
                <div className="mt-2 text-xs text-neutral-600 dark:text-white/60">
                  {t("fontSizeHint")}
                </div>
                <div className="mt-3">
                  <FontSizePicker
                      value={fontPx}
                      onChange={(px) => {
                        void updatePreferences({
                          fontSizePx: clampFontPx(px),
                        }).catch(() => undefined);
                      }}
                      labels={{
                        small: t("fontSmall"),
                        normal: t("fontNormal"),
                        large: t("fontLarge"),
                        extraLarge:t("fontExtraLarge")
                      }}
                  />
                </div>
              </div>

              <div className="ui-surface-muted p-3">
                <div className="ui-kicker">{t("language")}</div>
                <div className="mt-3">
                  {localeControl}
                </div>
              </div>

              {soundControl ? (
                <div className="ui-surface-muted p-3">
                  <div className="ui-kicker">{t("sound")}</div>
                  <div className="mt-2 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div className="text-xs text-neutral-600 dark:text-white/60">
                      {t("soundHint")}
                    </div>
                    <div className="shrink-0">
                      {soundControl}
                    </div>
                  </div>
                </div>
              ) : null}

              <button type="button" onClick={() => {setOpen(false);buttonRef.current?.focus();}} className="ui-btn-secondary w-full">
                {t("close")}
              </button>
            </div>
          </div>
        </>,
        document.body,
      )
    : null;

  return (
      <div ref={wrapRef} className="relative">
        <button
            ref={buttonRef}
            type="button"
            className="ui-btn-ide-ghost !w-8 !px-0"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={t("openSettings")}
            onClick={() => setOpen((v) => !v)}
        >
          <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.08A1.7 1.7 0 0 0 9 19.37a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.63 15 1.7 1.7 0 0 0 3 14H3a2 2 0 1 1 0-4h.08A1.7 1.7 0 0 0 4.63 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.63 1.7 1.7 0 0 0 10 3V3a2 2 0 1 1 4 0v.08A1.7 1.7 0 0 0 15 4.63a1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.37 9 1.7 1.7 0 0 0 21 10h.08a2 2 0 1 1 0 4H21a1.7 1.7 0 0 0-1.6 1Z"/></svg>
        </button>

        {menu}
      </div>
  );
}
