"use client";

import Image from "next/image";
import Link from "next/link";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter as useNextRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useResolvedAppTheme } from "@zoeskoul/preferences/react";
import { useAppPreferences } from "@zoeskoul/preferences/react";
import {
    ArrowRight,
    ArrowUpRight,
    Check,
    ChevronDown,
    ChevronRight,
    Code2,
    Dumbbell,
    Globe,
    GraduationCap,
    MessageCircleMore,
    Moon,
    Sun,
    TimerReset,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import NavButton from "@/components/ui/NavButton";
import { useRouter, usePathname } from "@/i18n/navigation";
import { cn } from "@zoeskoul/learner-ui/lib/cn";
import {
    buildTrialHref,
    saveOnboarding,
    startTrialSession,
} from "@/lib/onboarding/client";
import { persistLocale } from "@/lib/locale/persistLocale";
import HeaderSlick from "@/components/HeaderSlick";
import LearningEntryButton from "@/components/learning/LearningEntryButton";
import FooterSlick from "@/components/layout/FooterSlick";
import { resolveDeepTagged } from "@/i18n/resolveDeepTagged";
import { useTaggedT } from "@/i18n/tagged";
import RedirectOverlay from "@/components/shared/RedirectOverlay";
import {
    buildAuthenticateHref,
    buildAuthenticateHrefForTarget,
} from "@zoeskoul/auth-client/callback-url";
import type { PublicChallengeCardData } from "@/lib/practice/challenges/types";
import {
    AiTutorAvatar,
    AiTutorSpeechBubble,
} from "@/components/ai-tutor/AiTutorAvatar";
import {
    buildHomeSubjectShelf,
    type HomeSubjectShelfItem,
} from "@/lib/home/buildHomeSubjectShelf";
import { recordSubjectVisit } from "@zoeskoul/learning-client/legacy-compatible/subjects/client/recordSubjectVisit";
import PracticeEntryButton from "@/components/practice/PracticeEntryButton";
import {
    buildPracticeEntryHref,
    hasPracticeEntryIntent,
    removePracticeEntryIntent,
} from "@/lib/practice/entry";
import { ONBOARDING_TRIAL_TARGET_COUNT } from "@/lib/practice/experience/defaults";
import { buildStudentAppHref } from "@/lib/navigation/studentAppHref";
import DepartmentExperienceSection from "@/components/home/demo/DepartmentExperienceSection";
import HomeIdeDemo from "@/components/home/demo/HomeIdeDemo";
import LanguageExperienceDemo from "@/components/home/demo/LanguageExperienceDemo";
import {
    resolveDepartmentHomeExperiences,
    selectDepartmentHomeSubjects,
} from "@/lib/home/departmentHome";
import type {
    DiscoverySource,
    Level,
    OnboardingAffiliation,
    OnboardingUseMode,
    PreferredLanguage,
    StudyTime,
} from "@/lib/onboarding/schema";

type Choice = {
    label: string;
    value: string;
    hint?: string;
    icon?: LucideIcon;
};

type ThemePreference = "light" | "dark" | "";
type TrialIntent = "now" | "later" | "";

type OnboardingData = {
    useMode: OnboardingUseMode | "";
    learnerAffiliation: OnboardingAffiliation | "";
    teacherAffiliation: OnboardingAffiliation | "";
    learnerDepartments: string[];
    teacherDepartments: string[];
    preferredLanguage: PreferredLanguage | "";
    learningInterests: string[];
    level: Level | "";
    studyTime: StudyTime | "";
    discoverySource: DiscoverySource | "";
    themePreference: ThemePreference;
    trialIntent: TrialIntent;
};

export type OnboardingInitialState = {
    completed: boolean;
    skipped: boolean;
    data: Partial<OnboardingData>;
};

type StepId =
    | "useMode"
    | "learnerAffiliation"
    | "learnerDepartments"
    | "teacherAffiliation"
    | "teacherDepartments"
    | "preferredLanguage"
    | "learningInterests"
    | "level"
    | "studyTime"
    | "discoverySource"
    | "themePreference"
    | "trialIntent";

type StepConfig = {
    id: StepId;
    title: string;
    description: string;
    mode: "single" | "multi";
    choices: Choice[];
};

type SubjectCard = {
    id?: string;
    slug: string;
    enrolled: boolean;
    lastSeenAt: string | null;
    title: string;
    description: string;
    badge: string | null;
    imageUrl?: string | null;
    imageAlt?: string | null;
    catalogSlug: string;
    catalogTitle: string;
    catalogOrder: number;
    departmentId: string;
    departmentTitle: string;
};

type SubjectCatalogGroup = {
    slug: string;
    title: string;
    order: number;
    subjects: SubjectCard[];
};

type SafeT = ReturnType<typeof useTaggedT>["t"];
type ResolveText = ReturnType<typeof useTaggedT>["resolve"];

type StoredOnboardingSnapshot = {
    completed: boolean;
    open: boolean;
    stepIndex: number;
    data: OnboardingData;
};

type HighlightCard = {
    key: string;
    icon: LucideIcon;
    title: string;
    text: string;
    color:string;
};

const STORAGE_KEY = "zoeskoul.home.onboarding.v2";
const DISMISSED_KEY = "zoeskoul.home.avatar.dismissed.v1";
const TRIAL_LAST_SESSION_KEY = "zoeskoul.trial.lastSessionId";
const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? "ZoeSkoul";
const COLLAPSED_COURSE_LIMIT = 3;

const DEFAULT_DATA: OnboardingData = {
    useMode: "",
    learnerAffiliation: "",
    teacherAffiliation: "",
    learnerDepartments: [],
    teacherDepartments: [],
    preferredLanguage: "",
    learningInterests: [],
    level: "",
    studyTime: "",
    discoverySource: "",
    themePreference: "",
    trialIntent: "",
};

function groupSubjectsByCatalog(subjects: SubjectCard[]): SubjectCatalogGroup[] {
    const groups = new Map<string, SubjectCatalogGroup>();

    for (const subject of subjects) {
        const current = groups.get(subject.catalogSlug);

        if (current) {
            current.subjects.push(subject);
            continue;
        }

        groups.set(subject.catalogSlug, {
            slug: subject.catalogSlug,
            title: subject.catalogTitle,
            order: subject.catalogOrder,
            subjects: [subject],
        });
    }

    return Array.from(groups.values()).sort(
        (left, right) =>
            left.order - right.order || left.title.localeCompare(right.title),
    );
}

function emptyValueForStep(stepId: StepId): OnboardingData[StepId] {
    if (
        stepId === "learningInterests" ||
        stepId === "learnerDepartments" ||
        stepId === "teacherDepartments"
    ) {
        return [] as OnboardingData[StepId];
    }
    return "" as OnboardingData[StepId];
}
function normalizeOnboardingDataForSubjects(
    data: OnboardingData,
    subjects: SubjectCard[],
): OnboardingData {
    const allowedSubjectSlugs = new Set(subjects.map((subject) => subject.slug));

    const allowedDepartmentIds = new Set(
        subjects.map((subject) => subject.departmentId),
    );

    return {
        ...data,
        learnerDepartments: data.learnerDepartments.filter((id) =>
            allowedDepartmentIds.has(id),
        ),
        teacherDepartments: data.teacherDepartments.filter((id) =>
            allowedDepartmentIds.has(id),
        ),
        learningInterests: data.learningInterests.filter((slug) =>
            allowedSubjectSlugs.has(slug),
        ),
    };
}
const TAGGED_STEP_META: Omit<StepConfig, "choices">[] = [
    {
        id: "useMode",
        title: "@:steps.useMode.title",
        description: "@:steps.useMode.description",
        mode: "single",
    },
    {
        id: "learnerAffiliation",
        title: "@:steps.learnerAffiliation.title",
        description: "@:steps.learnerAffiliation.description",
        mode: "single",
    },
    {
        id: "learnerDepartments",
        title: "@:steps.learnerDepartments.title",
        description: "@:steps.learnerDepartments.description",
        mode: "multi",
    },
    {
        id: "teacherAffiliation",
        title: "@:steps.teacherAffiliation.title",
        description: "@:steps.teacherAffiliation.description",
        mode: "single",
    },
    {
        id: "teacherDepartments",
        title: "@:steps.teacherDepartments.title",
        description: "@:steps.teacherDepartments.description",
        mode: "multi",
    },
    {
        id: "preferredLanguage",
        title: "@:steps.preferredLanguage.title",
        description: "@:steps.preferredLanguage.description",
        mode: "single",
    },
    {
        id: "learningInterests",
        title: "@:steps.learningInterests.title",
        description: "@:steps.learningInterests.description",
        mode: "multi",
    },
    {
        id: "level",
        title: "@:steps.level.title",
        description: "@:steps.level.description",
        mode: "single",
    },
    {
        id: "studyTime",
        title: "@:steps.studyTime.title",
        description: "@:steps.studyTime.description",
        mode: "single",
    },
    {
        id: "discoverySource",
        title: "@:steps.discoverySource.title",
        description: "@:steps.discoverySource.description",
        mode: "single",
    },
    {
        id: "themePreference",
        title: "@:steps.themePreference.title",
        description: "@:steps.themePreference.description",
        mode: "single",
    },
    {
        id: "trialIntent",
        title: "@:steps.trialIntent.title",
        description: "@:steps.trialIntent.description",
        mode: "single",
    },
];

const TAGGED_MODE_CHOICES: Choice[] = [
    { label: "@:steps.choices.learn", value: "learner" },
    { label: "@:steps.choices.teach", value: "teacher" },
    { label: "@:steps.choices.both", value: "both" },
];

const TAGGED_AFFILIATION_CHOICES: Choice[] = [
    {
        label: "@:steps.choices.independent",
        value: "independent",
        hint: "@:steps.choices.independentHint",
    },
    {
        label: "@:steps.choices.institution",
        value: "institution",
        hint: "@:steps.choices.institutionHint",
    },
];

const TAGGED_DISCOVERY_CHOICES: Choice[] = [
    { label: "@:steps.choices.search", value: "search" },
    { label: "@:steps.choices.friend", value: "friend" },
    { label: "@:steps.choices.social", value: "social" },
    { label: "@:steps.choices.school-work", value: "school-work" },
    { label: "@:steps.choices.other", value: "other" },
];

const TAGGED_THEME_CHOICES: Choice[] = [
    {
        label: "@:labels.theme.light",
        value: "light",
        hint: "@:steps.choices.themeLightHint",
        icon: Sun,
    },
    {
        label: "@:labels.theme.dark",
        value: "dark",
        hint: "@:steps.choices.themeDarkHint",
        icon: Moon,
    },
];

const TAGGED_TRIAL_CHOICES: Choice[] = [
    {
        label: "@:steps.choices.trialNowLabel",
        value: "now",
        hint: "@:steps.choices.trialNowHint",
        icon: ArrowRight,
    },
    {
        label: "@:steps.choices.trialLaterLabel",
        value: "later",
        hint: "@:steps.choices.trialLaterHint",
    },
];

const TAGGED_HIGHLIGHT_CARDS = [
    {
        key: "language",
        icon: Globe,
        title: "@:highlights.cards.language.title",
        text: "@:highlights.cards.language.text",
        color: " text-[rgb(var(--ui-info)))]"
    },
    {
        key: "level",
        icon: GraduationCap,
        title: "@:highlights.cards.level.title",
        text: "@:highlights.cards.level.text",
        color: " text-[rgb(var(--ui-accent)))]"
    },
    {
        key: "pace",
        icon: TimerReset,
        title: "@:highlights.cards.pace.title",
        text: "@:highlights.cards.pace.text",
        color: " text-[rgb(var(--ui-warn)))]"
    },
] as const satisfies readonly HighlightCard[];

/* -------------------- small view primitives -------------------- */

function PageShell({ children }: { children: React.ReactNode }) {
    return (
        <main
            className="relative min-h-screen overflow-hidden pb-24 sm:pb-28"
            style={{
                backgroundColor: "rgb(var(--ui-bg) / 1)",
                color: "rgb(var(--ui-text) / 1)",
            }}
        >
            <div
                aria-hidden
                className="pointer-events-none absolute inset-0 opacity-[0.025] dark:opacity-[0.04]"
                style={{
                    backgroundImage:
                        "radial-gradient(circle at 1px 1px, rgba(0,0,0,0.8) 1px, transparent 0)",
                    backgroundSize: "18px 18px",
                }}
            />
            <div
                aria-hidden
                className="pointer-events-none absolute -top-16 left-[-8%] h-56 w-56 rounded-full bg-emerald-400/10 blur-3xl dark:bg-emerald-300/8"
            />
            <div
                aria-hidden
                className="pointer-events-none absolute right-[-8%] top-8 h-64 w-64 rounded-full bg-sky-400/10 blur-3xl dark:bg-sky-300/8"
            />
            <div className="relative">{children}</div>
        </main>
    );
}

function PageContainer({ children }: { children: React.ReactNode }) {
    return <div className="mx-auto max-w-6xl px-4 py-6 md:px-6 md:py-8">{children}</div>;
}

function Surface({
                     children,
                     className,
                 }: {
    children: React.ReactNode;
    className?: string;
}) {
    return <div className={cn("ui-page-surface", className)}>{children}</div>;
}

function SoftPanel({
                       children,
                       className,
                   }: {
    children: React.ReactNode;
    className?: string;
}) {
    return <div className={cn("ui-surface-soft", className)}>{children}</div>;
}

function SectionKicker({ children }: { children: React.ReactNode }) {
    return <div className="ui-kicker">{children}</div>;
}

function SectionTitle({
                          children,
                          className,
                      }: {
    children: React.ReactNode;
    className?: string;
}) {
    return (
        <h2
            className={cn(
                "mt-2 text-2xl font-semibold tracking-tight sm:text-3xl",
                className,
            )}
            style={{ color: "rgb(var(--ui-text) / 0.96)" }}
        >
            {children}
        </h2>
    );
}

function SectionLead({ children }: { children: React.ReactNode }) {
    return <p className="mt-3 text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.88)] sm:text-[15px] sm:leading-7">{children}</p>;
}

function ProgressBar({ value }: { value: number }) {
    const safe = Math.max(0, Math.min(100, value));
    return (
        <div className="ui-progress-track">
            <div className="ui-progress-fill" style={{ width: `${safe}%` }} />
        </div>
    );
}

function buttonClass(variant: "primary" | "secondary" | "ghost" = "secondary") {
    if (variant === "primary") return "ui-btn-primary";
    if (variant === "secondary") return "ui-btn-secondary";
    return "ui-btn-secondary bg-transparent shadow-none";
}

function LatestChallengeCard({
                                 challenge,
                             }: {
    challenge: PublicChallengeCardData;
}) {
    const { t } = useTaggedT("homeOnboarding");

    return (
        <motion.div
            initial={{ opacity: 0, x: -14, y: 8 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            transition={{ delay: 0.08, duration: 0.45 }}
            className="relative mx-auto w-full max-w-[290px] xl:-ml-10 xl:mt-4 xl:-rotate-1 xl:transition-transform xl:duration-300 xl:hover:-translate-y-1 xl:hover:rotate-0"
        >
            <div
                aria-hidden
                className="absolute -inset-3 rounded-[28px] bg-emerald-400/10 blur-2xl dark:bg-emerald-300/8"
            />

            <Link
                href={challenge.href}
                className="group relative block overflow-hidden rounded-2xl border border-[rgb(var(--ui-border)/0.92)] bg-[rgb(var(--ui-surface)/0.98)] shadow-[0_18px_48px_rgba(0,0,0,0.16)] outline-none transition-shadow hover:shadow-[0_22px_58px_rgba(0,0,0,0.22)] focus-visible:ring-2 focus-visible:ring-[rgb(var(--ui-ring)/0.35)]"
            >
                <div className="relative aspect-[16/9] overflow-hidden border-b border-[rgb(var(--ui-border)/0.82)] bg-[rgb(var(--ui-surface-2)/1)]">
                    {challenge.imageUrl ? (
                        <Image
                            src={challenge.imageUrl}
                            alt={challenge.imageAlt}
                            fill
                            sizes="(max-width: 1280px) 90vw, 290px"
                            className="object-cover transition-transform duration-500 group-hover:scale-[1.035]"
                        />
                    ) : (
                        <div className="absolute inset-0 p-3.5">
                            <div className="flex items-center gap-1.5 border-b border-[rgb(var(--ui-border)/0.78)] pb-2">
                                <span className="size-2 rounded-full bg-[rgb(var(--ui-danger)/0.58)]" />
                                <span className="size-2 rounded-full bg-[rgb(var(--ui-warn)/0.68)]" />
                                <span className="size-2 rounded-full bg-[rgb(var(--ui-accent)/0.58)]" />
                                <span className="ml-auto text-[9px] font-medium text-[rgb(var(--ui-text-muted)/0.7)]">
                                    challenge.py
                                </span>
                            </div>
                            <div className="mt-3 space-y-1.5 font-mono text-[10px] leading-4 text-[rgb(var(--ui-text-muted)/0.88)]">
                                <div>
                                    <span className="text-emerald-600 dark:text-emerald-300">def</span>{" "}
                                    solve_challenge():
                                </div>
                                <div className="pl-4"># build your solution</div>
                                <div className="pl-4 text-[rgb(var(--ui-text)/0.9)]">return result</div>
                            </div>
                        </div>
                    )}

                    <div className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-black/55 px-2.5 py-1 text-[10px] font-semibold text-white shadow-sm backdrop-blur-md">
                        <Code2 className="size-3" />
                        {t("latestChallenge.eyebrow")}
                    </div>
                </div>

                <div className="p-3.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[rgb(var(--ui-text-muted)/0.72)]">
                            zoeskoul.com
                        </span>
                        <span className="rounded-full bg-[rgb(var(--ui-accent)/0.09)] px-2 py-1 text-[9px] font-semibold text-[rgb(var(--ui-text)/0.82)]">
                            {t("latestChallenge.noAccount")}
                        </span>
                    </div>

                    <h2 className="mt-2 line-clamp-2 text-sm font-semibold leading-5 text-[rgb(var(--ui-text)/0.96)]">
                        {challenge.title}
                    </h2>
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-[1.1rem] text-[rgb(var(--ui-text-muted)/0.86)]">
                        {challenge.description}
                    </p>

                    <div className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[rgb(var(--ui-accent)/1)]">
                        {t("latestChallenge.cta")}
                        <ArrowUpRight className="size-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                    </div>
                </div>
            </Link>
        </motion.div>
    );
}

function HomePracticeCard({
                              isAuthenticated,
                              isSubscriber,
                              dailyTargetCount,
                              busy,
                              onGuestStart,
                          }: {
    isAuthenticated: boolean;
    isSubscriber: boolean;
    dailyTargetCount: number;
    busy: boolean;
    onGuestStart: () => void | Promise<void>;
}) {
    const { t } = useTaggedT("homeOnboarding");
    const questionCount = isAuthenticated
        ? dailyTargetCount
        : ONBOARDING_TRIAL_TARGET_COUNT;
    const copyPrefix = isSubscriber
        ? "practiceCard.unlimited"
        : isAuthenticated
          ? "practiceCard.daily"
          : "practiceCard.guest";

    return (
        <section id="practice" className="scroll-mt-24">
            <div className="ui-surface-info overflow-hidden p-4 sm:p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                    <div className="grid size-12 shrink-0 place-items-center rounded-xl border border-[rgb(var(--ui-info)/0.22)] bg-[rgb(var(--ui-info)/0.12)] text-[rgb(var(--ui-info))]">
                        <Dumbbell className="size-5" />
                    </div>

                    <div className="min-w-0 flex-1">
                        <div className="ui-kicker">
                            {t(`${copyPrefix}Kicker`)}
                        </div>
                        <h2 className="mt-1 text-lg font-semibold tracking-tight text-[rgb(var(--ui-text)/0.96)] sm:text-xl">
                            {t(`${copyPrefix}Title`, { count: questionCount })}
                        </h2>
                        <p className="mt-1.5 max-w-2xl text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.88)]">
                            {t(`${copyPrefix}Description`, { count: questionCount })}
                        </p>
                    </div>

                    <PracticeEntryButton
                        isAuthenticated={isAuthenticated}
                        authenticatedLabel={t(
                            isSubscriber
                                ? "practiceCard.unlimitedCta"
                                : "practiceCard.dailyCta",
                        )}
                        guestLabel={t("practiceCard.guestCta", { count: questionCount })}
                        loadingText={t("practiceCard.opening")}
                        onGuestClick={onGuestStart}
                        disabled={busy}
                        icon={<Dumbbell className="size-4 shrink-0" />}
                        className="ui-btn-info min-h-10 shrink-0 px-4"
                        fullWidth
                    />
                </div>
            </div>
        </section>
    );
}

/* -------------------- storage / formatting -------------------- */

function readStoredOnboarding(): StoredOnboardingSnapshot {
    if (typeof window === "undefined") {
        return { completed: false, open: false, stepIndex: 0, data: DEFAULT_DATA };
    }

    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            return { completed: false, open: false, stepIndex: 0, data: DEFAULT_DATA };
        }

        const parsed = JSON.parse(raw) as {
            completed?: boolean;
            open?: boolean;
            stepIndex?: number;
            data?: Partial<OnboardingData>;
        };

        return {
            completed: Boolean(parsed?.completed),
            open: Boolean(parsed?.open),
            stepIndex:
                typeof parsed?.stepIndex === "number" && parsed.stepIndex >= 0
                    ? parsed.stepIndex
                    : 0,
            data: {
                ...DEFAULT_DATA,
                ...(parsed?.data ?? {}),
                learningInterests: Array.isArray(parsed?.data?.learningInterests)
                    ? parsed.data.learningInterests
                    : [],
            },
        };
    } catch {
        return { completed: false, open: false, stepIndex: 0, data: DEFAULT_DATA };
    }
}

function saveStoredOnboarding(
    completed: boolean,
    data: OnboardingData,
    stepIndex = 0,
    open = false,
) {
    if (typeof window === "undefined") return;

    window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ completed, open, stepIndex, data }),
    );
}

function formatList(locale: string, items: string[]) {
    if (!items.length) return "";
    try {
        return new Intl.ListFormat(locale, {
            style: "long",
            type: "conjunction",
        }).format(items);
    } catch {
        return items.join(", ");
    }
}

function mapLanguageLabel(value: string, t: SafeT) {
    if (!value) return t("common.notSet");
    return t(`labels.language.${value}` as any, undefined, value);
}

function mapNextLocale(value: string, fallbackLocale: string) {
    const map: Record<string, string> = {
        english: "en",
        french: "fr",
        "haitian-creole": "ht",
    };
    return map[value] ?? fallbackLocale;
}

function mapLevelLabel(value: string, t: SafeT) {
    if (!value) return t("common.notSet");
    return t(`labels.level.${value}` as any, undefined, value);
}

function mapTimeLabel(value: string, t: SafeT) {
    if (!value) return t("common.notSet");
    return t(`labels.studyTime.${value}` as any, undefined, value);
}

function mapThemeLabel(value: string, t: SafeT) {
    if (!value) return t("common.notSet");
    return t(`labels.theme.${value}` as any, undefined, value);
}

function titleFromSlug(
    slug: string,
    subjects: SubjectCard[],
    resolveText: ResolveText,
) {
    const subject = subjects.find((s) => s.slug === slug);
    if (!subject) return slug;
    return resolveText(subject.title, { appName: APP_NAME }, slug);
}

function buildWelcomeMessage(
    data: OnboardingData,
    returning: boolean,
    subjects: SubjectCard[],
    t: SafeT,
    resolveText: ResolveText,
    locale: string,
) {
    const interestText = data.learningInterests.length
        ? formatList(
            locale,
            data.learningInterests
                .map((slug) => titleFromSlug(slug, subjects, resolveText))
                .slice(0, 2),
        )
        : t("welcome.fallbackGoals");

    if (returning) {
        return t("welcome.returning", { interestText });
    }

    return t("welcome.new", { interestText });
}

/* -------------------- avatar / speech -------------------- */

function AvatarWithQuestion({
                                text,
                                speaking,
                                side = "right",
                            }: {
    text: string;
    speaking: boolean;
    side?: "left" | "right";
}) {
    const { t } = useTaggedT("homeOnboarding");

    return (
        <div className="mx-auto flex w-full max-w-[360px] items-start justify-center">
            <div
                className={cn(
                    "flex items-start gap-2.5 sm:gap-3",
                    side === "left" ? "flex-row-reverse" : "flex-row",
                )}
            >
                <div className="pt-1">
                    <AiTutorAvatar
                        speaking={speaking}
                        size="lg"
                        label={t("common.guide")}
                    />
                </div>
                <div className="pt-1.5">
                    <AiTutorSpeechBubble text={text} side={side} />
                </div>
            </div>
        </div>
    );
}

/* -------------------- option / subject UI -------------------- */

function ChoiceButton({
                          active,
                          label,
                          hint,
                          onClick,
                          Icon,
                          disabled = false,
                      }: {
    active: boolean;
    label: string;
    hint?: string;
    onClick: () => void;
    Icon?: React.ComponentType<{ className?: string }>;
    disabled?: boolean;
}) {
    return (
        <button
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={onClick}
            className={cn(
                "flex w-full items-start justify-between gap-4 rounded-xl border px-3.5 py-3 text-left transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--ui-ring)/0.22)]",
                disabled && "cursor-not-allowed opacity-70",
                active
                    ? "border-[rgb(var(--ui-accent)/0.22)] bg-[rgb(var(--ui-accent)/0.08)]"
                    : "bg-[rgb(var(--ui-surface-2)/1)] border-[rgb(var(--ui-border)/1)] hover:border-[rgb(var(--ui-accent)/0.16)] hover:bg-[rgb(var(--ui-surface)/1)]",
            )}
        >
            <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-[rgb(var(--ui-text)/0.96)]">
                    {Icon ? <Icon className="size-4" /> : null}
                    <span>{label}</span>
                </div>
                {hint ? (
                    <div className="mt-1 text-xs text-[rgb(var(--ui-text-muted)/0.84)]">
                        {hint}
                    </div>
                ) : null}
            </div>

            <div
                className={cn(
                    "mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border transition-colors",
                    active
                        ? "border-[rgb(var(--ui-accent)/1)] bg-[rgb(var(--ui-accent)/1)] text-[rgb(var(--ui-text-invert)/1)]"
                        : "border-[rgb(var(--ui-border-strong)/1)]",
                )}
            >
                {active ? <Check className="size-3" /> : null}
            </div>
        </button>
    );
}

function CatalogSubjectChoices({
    subjects,
    selected,
    onToggle,
    disabled,
}: {
    subjects: SubjectCard[];
    selected: string[];
    onToggle: (slug: string) => void;
    disabled: boolean;
}) {
    const { t, resolve } = useTaggedT("homeOnboarding");
    const groups = useMemo(() => groupSubjectsByCatalog(subjects), [subjects]);
    const selectedSet = useMemo(() => new Set(selected), [selected]);
    const catalogSelectId = React.useId();
    const [selectedCatalogSlug, setSelectedCatalogSlug] = useState<string>(() => {
        const selectedCatalog = groups.find((group) =>
            group.subjects.some((subject) => selectedSet.has(subject.slug)),
        );

        return selectedCatalog?.slug ?? groups[0]?.slug ?? "";
    });
    const [showsAllCourses, setShowsAllCourses] = useState(false);

    useEffect(() => {
        if (
            groups.length === 0 ||
            groups.some((group) => group.slug === selectedCatalogSlug)
        ) {
            return;
        }

        const selectedCatalog = groups.find((group) =>
            group.subjects.some((subject) => selectedSet.has(subject.slug)),
        );

        setSelectedCatalogSlug(selectedCatalog?.slug ?? groups[0]?.slug ?? "");
        setShowsAllCourses(false);
    }, [groups, selectedCatalogSlug, selectedSet]);

    if (groups.length === 0) return null;

    const activeGroup =
        groups.find((group) => group.slug === selectedCatalogSlug) ?? groups[0];

    if (!activeGroup) return null;

    const selectedCount = activeGroup.subjects.filter((subject) =>
        selectedSet.has(subject.slug),
    ).length;
    const visibleSubjects = showsAllCourses
        ? activeGroup.subjects
        : activeGroup.subjects.slice(0, COLLAPSED_COURSE_LIMIT);
    const hiddenCount = activeGroup.subjects.length - visibleSubjects.length;
    const courseCountLabel =
        activeGroup.subjects.length === 1
            ? t("steps.learningInterests.catalogPicker.oneCourse")
            : t("steps.learningInterests.catalogPicker.manyCourses", {
                  count: activeGroup.subjects.length,
              });
    const selectedCountLabel =
        selectedCount === 1
            ? t("steps.learningInterests.catalogPicker.oneSelected")
            : t("steps.learningInterests.catalogPicker.manySelected", {
                  count: selectedCount,
              });

    return (
        <div className="grid gap-3">
            <div className="grid gap-1.5">
                <label
                    htmlFor={catalogSelectId}
                    className="text-xs font-semibold text-[rgb(var(--ui-text-muted)/0.92)]"
                >
                    {t("steps.learningInterests.catalogPicker.catalogLabel")}
                </label>

                <div className="relative">
                    <select
                        id={catalogSelectId}
                        value={activeGroup.slug}
                        onChange={(event) => {
                            setSelectedCatalogSlug(event.target.value);
                            setShowsAllCourses(false);
                        }}
                        disabled={disabled}
                        className={cn(
                            "h-11 w-full appearance-none rounded-xl border border-[rgb(var(--ui-border)/1)]",
                            "bg-[rgb(var(--ui-surface-2)/0.82)] px-3.5 pr-10 text-sm font-semibold text-[rgb(var(--ui-text)/0.96)]",
                            "outline-none transition-colors focus:border-[rgb(var(--ui-accent)/0.58)] focus:ring-2 focus:ring-[rgb(var(--ui-ring)/0.16)]",
                            disabled
                                ? "cursor-not-allowed opacity-70"
                                : "cursor-pointer hover:border-[rgb(var(--ui-accent)/0.28)]",
                        )}
                    >
                        {groups.map((group) => (
                            <option key={group.slug} value={group.slug}>
                                {group.title}
                            </option>
                        ))}
                    </select>

                    <ChevronDown
                        aria-hidden="true"
                        className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-[rgb(var(--ui-text-muted)/0.84)]"
                    />
                </div>

                <p className="text-xs text-[rgb(var(--ui-text-muted)/0.78)]">
                    {t("steps.learningInterests.catalogPicker.catalogHelp")}
                </p>
            </div>

            <div className="overflow-hidden rounded-xl border border-[rgb(var(--ui-border)/1)] bg-[rgb(var(--ui-surface-2)/0.52)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgb(var(--ui-border)/1)] px-3.5 py-3">
                    <div className="text-sm font-semibold text-[rgb(var(--ui-text)/0.96)]">
                        {t("steps.learningInterests.catalogPicker.coursesTitle", {
                            catalog: activeGroup.title,
                        })}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-[rgb(var(--ui-text-muted)/0.84)]">
                        <span>{courseCountLabel}</span>
                        {selectedCount > 0 ? (
                            <span className="font-medium text-[rgb(var(--ui-accent)/1)]">
                                {selectedCountLabel}
                            </span>
                        ) : null}
                    </div>
                </div>

                <div className="p-2.5">
                    <div className="grid gap-2">
                        {visibleSubjects.map((subject) => (
                            <ChoiceButton
                                key={subject.slug}
                                active={selectedSet.has(subject.slug)}
                                label={resolve(
                                    subject.title,
                                    { appName: APP_NAME },
                                    subject.slug,
                                )}
                                hint={resolve(
                                    subject.badge,
                                    { appName: APP_NAME },
                                    undefined,
                                )}
                                onClick={() => onToggle(subject.slug)}
                                disabled={disabled}
                            />
                        ))}
                    </div>

                    {hiddenCount > 0 || showsAllCourses ? (
                        <button
                            type="button"
                            onClick={() => setShowsAllCourses((current) => !current)}
                            disabled={disabled}
                            className={cn(
                                buttonClass("ghost"),
                                "mt-2 h-8 w-full text-xs",
                            )}
                        >
                            {showsAllCourses
                                ? t(
                                      "steps.learningInterests.catalogPicker.showLess",
                                  )
                                : t(
                                      "steps.learningInterests.catalogPicker.showMore",
                                      { count: hiddenCount },
                                  )}
                        </button>
                    ) : null}
                </div>
            </div>
        </div>
    );
}

function SubjectImageStrip({ subjects }: { subjects: SubjectCard[] }) {
    const { t, resolve } = useTaggedT("homeOnboarding");

    if (!subjects.length) return null;

    return (
        <div className="grid gap-3 sm:grid-cols-3">
            {subjects.slice(0, 3).map((subject) => {
                const title = resolve(subject.title, { appName: APP_NAME }, subject.slug);
                const badge = resolve(
                    subject.badge,
                    { appName: APP_NAME },
                    t("common.featured"),
                );
                const alt = resolve(subject.imageAlt, { appName: APP_NAME }, title);

                return (
                    <div
                        key={subject.slug}
                        className="ui-page-surface group relative overflow-hidden rounded-2xl"
                    >
                        <div className="relative aspect-[1.45/1]">
                            {subject.imageUrl ? (
                                <Image
                                    src={subject.imageUrl}
                                    alt={alt}
                                    fill
                                    sizes="(max-width: 640px) 100vw, 33vw"
                                    className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                            ) : (
                                <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(16,185,129,0.14),rgba(59,130,246,0.10))]" />
                            )}
                            <div className="absolute inset-0 bg-gradient-to-t from-black/40 via-black/5 to-transparent" />
                            <div className="absolute inset-x-0 bottom-0 p-3">
                                <div className="inline-flex rounded-full border border-white/15 bg-white/15 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-md">
                                    {badge}
                                </div>
                                <div className="mt-1 text-sm font-medium text-white">{title}</div>
                            </div>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

function TrialSubjectChooser({
                                 subjects,
                                 selected,
                                 onSelect,
                             }: {
    subjects: SubjectCard[];
    selected: string | null;
    onSelect: (slug: string) => void;
}) {
    const { resolve } = useTaggedT("homeOnboarding");

    if (!subjects.length) return null;

    return (
        <div className="flex flex-wrap gap-2">
            {subjects.map((subject) => {
                const active = selected === subject.slug;
                const title = resolve(subject.title, { appName: APP_NAME }, subject.slug);

                return (
                    <button
                        key={subject.slug}
                        type="button"
                        onClick={() => onSelect(subject.slug)}
                        className={cn(
                            "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
                            active
                                ? "border-[rgb(var(--ui-accent)/0.22)] bg-[rgb(var(--ui-accent)/0.08)] text-[rgb(var(--ui-text)/0.96)]"
                                : "border-[rgb(var(--ui-border)/1)] bg-[rgb(var(--ui-surface)/1)] text-[rgb(var(--ui-text-muted)/1)] hover:bg-[rgb(var(--ui-hover)/1)] hover:text-[rgb(var(--ui-text)/1)]",
                        )}
                    >
                        {title}
                    </button>
                );
            })}
        </div>
    );
}

function PreAuthEntryPanel({
    onNewUser,
    onReturningUser,
}: {
    onNewUser: () => void;
    onReturningUser: () => void;
}) {
    const { t } = useTaggedT("homeOnboarding");

    return (
        <div className="space-y-4">
            <AvatarWithQuestion text={t("entry.avatarText", { appName: APP_NAME })} speaking />
            <Surface className="mx-auto max-w-[520px] p-4 sm:p-5">
                <div className="ui-kicker">{t("entry.kicker")}</div>
                <h2 className="ui-title-md mt-2">{t("entry.title", { appName: APP_NAME })}</h2>
                <p className="ui-meta mt-2">{t("entry.description", { appName: APP_NAME })}</p>

                <div className="mt-5 grid gap-2.5">
                    <button
                        type="button"
                        className={cn(buttonClass("primary"), "h-10 w-full justify-between px-4")}
                        onClick={onNewUser}
                    >
                        <span>{t("entry.newUser")}</span>
                        <ArrowRight className="size-4" />
                    </button>
                    <button
                        type="button"
                        className={cn(buttonClass("secondary"), "h-10 w-full justify-between px-4")}
                        onClick={onReturningUser}
                    >
                        <span>{t("entry.returningUser")}</span>
                        <ArrowRight className="size-4" />
                    </button>
                </div>

                <p className="ui-meta mt-3">{t("entry.helper")}</p>
            </Surface>
        </div>
    );
}

/* -------------------- onboarding panel -------------------- */

// replace your OnboardingPanel signature with this

function OnboardingPanel({
                             data,
                             setData,
                             onSkipAll,
                             onFinish,
                             onProgress,
                             subjectOptions,
                             locale,
                             onThemeSelect,
                             isAuthenticated,
                             initialStepIndex,
                             onRequestLocaleChange,
                             busy,
                         }: {
    data: OnboardingData;
    setData: React.Dispatch<React.SetStateAction<OnboardingData>>;
    onSkipAll: () => void;
    onFinish: (finalData: OnboardingData) => void;
    onProgress: (data: OnboardingData) => Promise<void>;
    subjectOptions: SubjectCard[];
    locale: string;
    onThemeSelect: (theme: "light" | "dark") => void;
    isAuthenticated: boolean;
    initialStepIndex: number;
    onRequestLocaleChange: (args: {
        nextLocale: string;
        nextData: OnboardingData;
        stepIndex: number;
    }) => void;
    busy: boolean;
}) {
    const { t } = useTaggedT("homeOnboarding");
    const [stepIndex, setStepIndex] = useState(initialStepIndex);

    useEffect(() => {
        setStepIndex(initialStepIndex);
    }, [initialStepIndex]);

    useEffect(() => {
        saveStoredOnboarding(false, data, stepIndex, true);
    }, [data, stepIndex]);

    const localizedStepMeta = useMemo(
        () =>
            resolveDeepTagged(
                TAGGED_STEP_META,
                (key, values) => t(key, values),
                { appName: APP_NAME },
            ) as Omit<StepConfig, "choices">[],
        [t],
    );

    const modeChoices = useMemo(
        () =>
            resolveDeepTagged(
                TAGGED_MODE_CHOICES,
                (key, values) => t(key, values),
                { appName: APP_NAME },
            ) as Choice[],
        [t],
    );

    const affiliationChoices = useMemo(
        () =>
            resolveDeepTagged(
                TAGGED_AFFILIATION_CHOICES,
                (key, values) => t(key, values),
                { appName: APP_NAME },
            ) as Choice[],
        [t],
    );

    const discoveryChoices = useMemo(
        () =>
            resolveDeepTagged(
                TAGGED_DISCOVERY_CHOICES,
                (key, values) => t(key, values),
                { appName: APP_NAME },
            ) as Choice[],
        [t],
    );

    const themeChoices = useMemo(
        () =>
            resolveDeepTagged(
                TAGGED_THEME_CHOICES,
                (key, values) => t(key, values),
                { appName: APP_NAME },
            ) as Choice[],
        [t],
    );

    const trialChoices = useMemo(
        () =>
            resolveDeepTagged(
                TAGGED_TRIAL_CHOICES,
                (key, values) => t(key, values),
                { appName: APP_NAME },
            ) as Choice[],
        [t],
    );

    const departmentChoices = useMemo<Choice[]>(() => {
        const seen = new Map<string, string>();

        for (const subject of subjectOptions) {
            if (!seen.has(subject.departmentId)) {
                seen.set(subject.departmentId, subject.departmentTitle);
            }
        }

        return Array.from(seen, ([value, label]) => ({ value, label }));
    }, [subjectOptions]);

    const learnerEnabled = data.useMode === "learner" || data.useMode === "both";
    const teacherEnabled = data.useMode === "teacher" || data.useMode === "both";

    const learnerSubjectOptions = useMemo(() => {
        if (!data.learnerDepartments.length) return subjectOptions;
        const selected = new Set(data.learnerDepartments);
        return subjectOptions.filter((subject) => selected.has(subject.departmentId));
    }, [data.learnerDepartments, subjectOptions]);

    const dynamicStepConfig: StepConfig[] = useMemo(() => {
        const visibleSteps = localizedStepMeta.filter((step) => {
            if (step.id === "trialIntent") return !isAuthenticated;
            if (
                step.id === "learnerAffiliation" ||
                step.id === "learnerDepartments" ||
                step.id === "learningInterests" ||
                step.id === "level" ||
                step.id === "studyTime"
            ) {
                return learnerEnabled;
            }
            if (
                step.id === "teacherAffiliation" ||
                step.id === "teacherDepartments"
            ) {
                return teacherEnabled;
            }
            return true;
        });

        return visibleSteps.map((step) => {
            if (step.id === "useMode") {
                return { ...step, choices: modeChoices };
            }

            if (
                step.id === "learnerAffiliation" ||
                step.id === "teacherAffiliation"
            ) {
                return { ...step, choices: affiliationChoices };
            }

            if (
                step.id === "learnerDepartments" ||
                step.id === "teacherDepartments"
            ) {
                return { ...step, choices: departmentChoices };
            }

            if (step.id === "preferredLanguage") {
                return {
                    ...step,
                    choices: [
                        { label: t("labels.language.english"), value: "english" },
                        { label: t("labels.language.french"), value: "french" },
                        { label: t("labels.language.haitian-creole"), value: "haitian-creole" },
                    ],
                };
            }

            if (step.id === "learningInterests") {
                return { ...step, choices: [] };
            }

            if (step.id === "level") {
                return {
                    ...step,
                    choices: [
                        { label: t("labels.level.beginner"), value: "beginner" },
                        { label: t("labels.level.intermediate"), value: "intermediate" },
                        { label: t("labels.level.advanced"), value: "advanced" },
                    ],
                };
            }

            if (step.id === "studyTime") {
                return {
                    ...step,
                    choices: [
                        { label: t("labels.studyTime.1-2-hours"), value: "1-2-hours" },
                        { label: t("labels.studyTime.3-5-hours"), value: "3-5-hours" },
                        { label: t("labels.studyTime.6-plus-hours"), value: "6-plus-hours" },
                    ],
                };
            }

            if (step.id === "themePreference") {
                return { ...step, choices: themeChoices };
            }

            if (step.id === "trialIntent") {
                return { ...step, choices: trialChoices };
            }

            return { ...step, choices: discoveryChoices };
        });
    }, [
        localizedStepMeta,
        isAuthenticated,
        learnerEnabled,
        teacherEnabled,
        modeChoices,
        affiliationChoices,
        departmentChoices,
        t,
        themeChoices,
        trialChoices,
        discoveryChoices,
    ]);

    useEffect(() => {
        if (stepIndex >= dynamicStepConfig.length) {
            setStepIndex(Math.max(0, dynamicStepConfig.length - 1));
        }
    }, [dynamicStepConfig.length, stepIndex]);

    const step = dynamicStepConfig[Math.min(stepIndex, dynamicStepConfig.length - 1)];
    const total = dynamicStepConfig.length;
    const progress = ((stepIndex + 1) / total) * 100;

    const currentValue = data[step.id];
    const canContinue = Array.isArray(currentValue)
        ? currentValue.length > 0
        : Boolean(currentValue);

    const questionText = useMemo(
        () => `${step.title} ${step.description}`,
        [step],
    );

    const handleToggle = (value: string) => {
        let next =
            step.mode === "multi"
                ? (() => {
                    const current = Array.isArray(data[step.id])
                        ? (data[step.id] as string[])
                        : [];
                    const set = new Set(current);
                    if (set.has(value)) set.delete(value);
                    else set.add(value);
                    return { ...data, [step.id]: Array.from(set) } as OnboardingData;
                })()
                : ({ ...data, [step.id]: value } as OnboardingData);

        if (step.id === "useMode") {
            if (value === "learner") {
                next = {
                    ...next,
                    teacherAffiliation: "",
                    teacherDepartments: [],
                };
            } else if (value === "teacher") {
                next = {
                    ...next,
                    learnerAffiliation: "",
                    learnerDepartments: [],
                    learningInterests: [],
                    level: "",
                    studyTime: "",
                };
            }
        }

        if (step.id === "learnerDepartments") {
            const selectedDepartments = new Set(next.learnerDepartments);
            next = {
                ...next,
                learningInterests: next.learningInterests.filter((slug) => {
                    const subject = subjectOptions.find((item) => item.slug === slug);
                    return Boolean(subject && selectedDepartments.has(subject.departmentId));
                }),
            };
        }

        setData(next);
        saveStoredOnboarding(false, next, stepIndex, true);

        if (step.id === "themePreference" && step.mode === "single") {
            onThemeSelect(value === "dark" ? "dark" : "light");
        }
    };

    const handleContinue = async () => {
        if (!canContinue || busy) return;

        if (step.id === "themePreference" && typeof currentValue === "string" && currentValue) {
            onThemeSelect(currentValue === "dark" ? "dark" : "light");
        }

        try {
            await onProgress(data);
        } catch (error) {
            console.error("Failed to persist onboarding progress", error);
        }

        if (stepIndex === total - 1) {
            onFinish(data);
            return;
        }

        const nextStepIndex = stepIndex + 1;

        if (
            step.id === "preferredLanguage" &&
            typeof currentValue === "string" &&
            currentValue
        ) {
            const nextLocale = mapNextLocale(currentValue, locale);
            persistLocale(nextLocale);

            if (nextLocale !== locale) {
                saveStoredOnboarding(false, data, nextStepIndex, true);
                onRequestLocaleChange({
                    nextLocale,
                    nextData: data,
                    stepIndex: nextStepIndex,
                });
                return;
            }
        }

        setStepIndex(nextStepIndex);
        saveStoredOnboarding(false, data, nextStepIndex, true);
    };

    const handleBack = () => {
        if (busy) return;
        const nextStepIndex = Math.max(0, stepIndex - 1);
        setStepIndex(nextStepIndex);
        saveStoredOnboarding(false, data, nextStepIndex, true);
    };

    const handleSkipCurrent = () => {
        if (busy) return;

        const next = {
            ...data,
            [step.id]: emptyValueForStep(step.id),
        } as OnboardingData;

        setData(next);

        if (stepIndex === total - 1) {
            saveStoredOnboarding(false, next, stepIndex, true);
            onFinish(next);
            return;
        }

        const nextStepIndex = stepIndex + 1;
        setStepIndex(nextStepIndex);
        saveStoredOnboarding(false, next, nextStepIndex, true);
    };

    const side: "left" | "right" = stepIndex % 2 === 0 ? "right" : "left";
    const requiredStep =
        step.id === "useMode" ||
        step.id === "learnerAffiliation" ||
        step.id === "teacherAffiliation" ||
        step.id === "learnerDepartments" ||
        step.id === "teacherDepartments";

    return (
        <div className="space-y-4">
            <AvatarWithQuestion text={questionText} speaking side={side} />

            {step.id === "learningInterests" ? (
                <div className="mx-auto max-w-[520px]">
                    <SubjectImageStrip subjects={learnerSubjectOptions} />
                </div>
            ) : null}

            <Surface className="mx-auto max-w-[520px] p-4">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                        <div className="ui-title-sm">{t("panel.title")}</div>
                        <div className="mt-1 text-sm leading-5.5 text-[rgb(var(--ui-text-muted)/0.84)]">
                            {t("panel.description")}
                        </div>
                    </div>

                    <div className="flex w-full flex-wrap items-center justify-end gap-1.5 sm:w-auto sm:flex-nowrap">
                        {!requiredStep ? (
                            <button
                                type="button"
                                onClick={handleSkipCurrent}
                                disabled={busy}
                                className={cn(
                                    buttonClass("ghost"),
                                    "h-7 w-auto shrink-0 whitespace-nowrap px-2.5 text-[11px] font-medium sm:text-xs"
                                )}
                            >
                                {t("panel.skipCurrent", undefined, "Skip question")}
                            </button>
                        ) : null}

                        {!isAuthenticated ? (
                            <button
                                type="button"
                                onClick={onSkipAll}
                                disabled={busy}
                                className={cn(
                                    buttonClass("ghost"),
                                    "h-7 w-auto shrink-0 whitespace-nowrap px-2.5 text-[11px] font-medium sm:text-xs"
                                )}
                            >
                                {t("panel.skipAll", undefined, "Skip all")}
                            </button>
                        ) : null}
                    </div>
                </div>

                <div className="mt-4 space-y-2">
                    <ProgressBar value={progress} />
                    <div className="ui-meta">
                        {t("panel.step", { current: stepIndex + 1, total })}
                    </div>
                </div>

                <div className="mt-4 grid gap-2.5">
                    {step.id === "learningInterests" ? (
                        <CatalogSubjectChoices
                            subjects={learnerSubjectOptions}
                            selected={data.learningInterests}
                            onToggle={handleToggle}
                            disabled={busy}
                        />
                    ) : (
                        step.choices.map((choice) => {
                            const active = Array.isArray(currentValue)
                                ? currentValue.includes(choice.value)
                                : currentValue === choice.value;

                            return (
                                <ChoiceButton
                                    key={choice.value}
                                    active={active}
                                    label={choice.label}
                                    hint={choice.hint}
                                    onClick={() => handleToggle(choice.value)}
                                    Icon={choice.icon}
                                    disabled={busy}
                                />
                            );
                        })
                    )}
                </div>

                <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <button
                        type="button"
                        onClick={handleBack}
                        disabled={stepIndex === 0 || busy}
                        className={cn(buttonClass("ghost"), "h-8 w-full text-sm sm:w-auto")}
                    >
                        {t("panel.back")}
                    </button>

                    <button
                        type="button"
                        onClick={handleContinue}
                        disabled={!canContinue || busy}
                        className={cn(buttonClass("primary"), "h-8 w-full gap-1.5 text-sm sm:w-auto")}
                    >
                        {stepIndex === total - 1 ? t("panel.finish") : t("panel.continue")}
                        <ChevronRight className="size-3.5" />
                    </button>
                </div>
            </Surface>
        </div>
    );
}

/* -------------------- personalized sections -------------------- */

function PersonalizedHighlights({ data }: { data: OnboardingData }) {
    const { t, resolve } = useTaggedT("homeOnboarding");

    const cards = useMemo<readonly HighlightCard[]>(
        () =>
            TAGGED_HIGHLIGHT_CARDS.map((card) => ({
                key: card.key,
                icon: card.icon,
                title: resolve(card.title, { appName: APP_NAME }, card.title),
                text: resolve(card.text, { appName: APP_NAME }, card.text),
                color: card.color
            })),
        [resolve],
    );

    const valuesByKey = {
        language: mapLanguageLabel(data.preferredLanguage, t),
        level: mapLevelLabel(data.level, t),
        pace: mapTimeLabel(data.studyTime, t),
    } as const;

    return (
        <div className="grid gap-4 md:grid-cols-3">
            {cards.map((card) => {
                const Icon = card.icon;
                const value =
                    card.key === "language"
                        ? valuesByKey.language
                        : card.key === "level"
                            ? valuesByKey.level
                            : valuesByKey.pace;

                return (
                    <div key={card.key} className="ui-stat-card ui-surface p-4">
                        <div className="flex items-start gap-3">
                            <div className="rounded-xl border border-emerald-500/15 bg-emerald-500/10 p-2 text-emerald-700 dark:border-emerald-300/15 dark:bg-emerald-300/10 dark:text-emerald-200">
                                <Icon className={`${card.color} size-4`} />
                            </div>

                            <div className="min-w-0">
                                <div className="ui-meta">{card.title}</div>
                                <div className="mt-1 text-sm font-medium text-[rgb(var(--ui-text)/0.96)]">
                                    {value}
                                </div>
                            </div>
                        </div>

                        <p className="mt-3 text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.84)]">
                            {card.text}
                        </p>
                    </div>
                );
            })}
        </div>
    );
}

function SubjectGrid({
                         items,
                         locale,
                     }: {
    items: Array<HomeSubjectShelfItem<SubjectCard>>;
    locale: string;
}) {
    const { t, resolve } = useTaggedT("homeOnboarding");
    const reduceMotion = useReducedMotion();

    return (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {items.map(({ subject, kind }) => {
                const title = resolve(subject.title, { appName: APP_NAME }, subject.slug);
                const description = resolve(subject.description, { appName: APP_NAME }, "");
                const statusLabel =
                    kind === "current"
                        ? t("recommended.current")
                        : t("recommended.recommendation");
                const actionLabel =
                    kind === "current"
                        ? t("recommended.continueSubject")
                        : t("recommended.exploreSubject");
                const alt = resolve(subject.imageAlt, { appName: APP_NAME }, title);

                return (
                    <Link
                        key={subject.slug}
                        href={buildStudentAppHref({
                            pathname: `/subjects/${subject.slug}/modules`,
                            locale,
                        })}
                        onClick={() => {
                            // The same endpoint enrolls a new learner and refreshes
                            // lastSeenAt for a current course. keepalive lets the
                            // navigation continue without delaying the learner.
                            void recordSubjectVisit(subject.slug);
                        }}
                        className="group block"
                    >
                        <motion.div whileHover={reduceMotion ? undefined : { y: -3 }}>
                            <Surface className="h-full overflow-hidden p-0 transition-colors group-hover:border-[rgb(var(--ui-accent)/0.18)]">
                                <div className="relative aspect-[1.5/1]">
                                    {subject.imageUrl ? (
                                        <Image
                                            src={subject.imageUrl}
                                            alt={alt}
                                            fill
                                            sizes="(max-width: 640px) 100vw, (max-width: 1280px) 50vw, 25vw"
                                            className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                        />
                                    ) : (
                                        <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(16,185,129,0.14),rgba(59,130,246,0.10))]" />
                                    )}
                                    <div className="absolute inset-0 bg-gradient-to-t from-black/40 via-black/5 to-transparent" />
                                    <div
                                        className={cn(
                                            "absolute left-3 top-3 rounded-full border px-2 py-0.5 text-[11px] font-medium backdrop-blur-md",
                                            kind === "current"
                                                ? "border-[rgb(var(--ui-accent)/0.30)] bg-[rgb(var(--ui-accent)/0.88)] text-[rgb(var(--ui-text-invert)/1)]"
                                                : "border-white/15 bg-white/15 text-white",
                                        )}
                                    >
                                        {statusLabel}
                                    </div>
                                </div>

                                <div className="p-4">
                                    <div className="text-base font-medium text-[rgb(var(--ui-text)/0.96)]">
                                        {title}
                                    </div>

                                    <p className="mt-2 text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.84)]">
                                        {description}
                                    </p>

                                    <div className="mt-5 flex items-center gap-2 text-sm font-medium text-[rgb(var(--ui-text)/0.96)]">
                                        {actionLabel}
                                        <ChevronRight className="size-4" />
                                    </div>
                                </div>
                            </Surface>
                        </motion.div>
                    </Link>
                );
            })}
        </div>
    );
}

/* -------------------- main client -------------------- */

export default function HomePageAvatarOnboardingClient({
                                                           initialSubjects,
                                                           locale,
                                                           isAuthenticated,
                                                           isSubscriber,
                                                           latestChallenge,
                                                           dailyPracticeTargetCount,
                                                           forceOnboarding = false,
                                                           completionHref = null,
                                                           initialOnboarding = null,
                                                       }: {
    initialSubjects: SubjectCard[];
    locale: string;
    isAuthenticated: boolean;
    isSubscriber: boolean;
    latestChallenge: PublicChallengeCardData | null;
    dailyPracticeTargetCount: number;
    forceOnboarding?: boolean;
    completionHref?: string | null;
    initialOnboarding?: OnboardingInitialState | null;
}) {
    const { t, resolve } = useTaggedT("homeOnboarding");
    const reduceMotion = useReducedMotion();
    const resolvedTheme = useResolvedAppTheme();
    const { updatePreferences } = useAppPreferences();
    const router = useRouter();
    const nextRouter = useNextRouter();
    const searchParams = useSearchParams();
    const pathname = usePathname();

    const [hydrated, setHydrated] = useState(false);
    const [subjects] = useState<SubjectCard[]>(initialSubjects);

    const [onboardingData, setOnboardingData] =
        useState<OnboardingData>(DEFAULT_DATA);
    const [showOnboarding, setShowOnboarding] = useState(false);
    const [completed, setCompleted] = useState(false);
    const [bubbleCollapsed, setBubbleCollapsed] = useState(false);
    const [resumeStepIndex, setResumeStepIndex] = useState(0);

    const [trialSubjectSlug, setTrialSubjectSlug] = useState<string | null>(null);
    const [bootstrapped, setBootstrapped] = useState(false);
    const [trialBusy, setTrialBusy] = useState(false);
    const [trialErr, setTrialErr] = useState<string | null>(null);
    const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<null | {
        locale: string;
        label: string;
    }>(null);
    const [skipped, setSkipped] = useState(false);

    const redirectingRef = useRef(false);
    const practiceEntryHandledRef = useRef(false);
// 1) add this near your other memo/state setup, after pathname/router

    const studentHomeHref = useMemo(
        () => buildStudentAppHref({ pathname: "/subjects", locale }),
        [locale],
    );
    const newUserAuthHref = useMemo(
        () =>
            buildAuthenticateHrefForTarget({
                locale,
                targetPathname: "/onboarding",
                search: new URLSearchParams({ returnTo: studentHomeHref }).toString(),
            }),
        [locale, studentHomeHref],
    );
    const returningUserAuthHref = useMemo(
        () => buildAuthenticateHref(studentHomeHref),
        [studentHomeHref],
    );
    const practiceEntryRequested = hasPracticeEntryIntent(searchParams);
    function redirectToTrial(href: string) {
        redirectingRef.current = true;
        nextRouter.replace(href);
    }

    const applyThemeChoice = React.useCallback(
        (theme: "light" | "dark") => {
            void updatePreferences({ theme }).catch(() => undefined);
        },
        [updatePreferences],
    );
// 3) add these handlers near your other handlers

    const openOnboardingFlow = () => {
        setCompleted(false);
        setSkipped(false);
        setPendingLocaleSwitch(null);
        setShowOnboarding(true);
        setBubbleCollapsed(false);

        // saveStoredOnboarding(false, onboardingData, resumeStepIndex, true);

        if (typeof window !== "undefined") {
            window.localStorage.removeItem(DISMISSED_KEY);
        }
    };

    const handleNewUserAuth = () => {
        router.push(newUserAuthHref as any);
    };

    const handleReturningUserAuth = () => {
        router.push(returningUserAuthHref as any);
    };
// 2) replace your bootstrapping effect with this

    useEffect(() => {
        const stored = readStoredOnboarding();

        const dismissed =
            typeof window !== "undefined" &&
            window.localStorage.getItem(DISMISSED_KEY) === "1";

        const serverData = initialOnboarding
            ? {
                ...DEFAULT_DATA,
                ...initialOnboarding.data,
                learnerDepartments: initialOnboarding.data.learnerDepartments ?? [],
                teacherDepartments: initialOnboarding.data.teacherDepartments ?? [],
                learningInterests: initialOnboarding.data.learningInterests ?? [],
            }
            : null;
        const effectiveCompleted = isAuthenticated
            ? Boolean(initialOnboarding?.completed)
            : false;
        const effectiveSkipped = isAuthenticated
            ? Boolean(initialOnboarding?.skipped)
            : dismissed;
        const shouldResumeStoredDraft =
            isAuthenticated &&
            forceOnboarding &&
            stored.open;

        const sourceData = isAuthenticated
            ? shouldResumeStoredDraft
                ? {
                    ...(serverData ?? DEFAULT_DATA),
                    ...stored.data,
                    learnerDepartments: stored.data.learnerDepartments ?? [],
                    teacherDepartments: stored.data.teacherDepartments ?? [],
                    learningInterests: stored.data.learningInterests ?? [],
                }
                : serverData ?? stored.data
            : DEFAULT_DATA;
        const normalizedData = normalizeOnboardingDataForSubjects(
            sourceData,
            subjects,
        );

        setOnboardingData(normalizedData);
        setCompleted(effectiveCompleted);
        setSkipped(effectiveSkipped);
        setResumeStepIndex(
            shouldResumeStoredDraft ? stored.stepIndex : 0,
        );

        setShowOnboarding(
            isAuthenticated ? Boolean(forceOnboarding) : false,
        );
        setBubbleCollapsed(
            Boolean(effectiveCompleted || effectiveSkipped || isAuthenticated),
        );
        setHydrated(true);
        setBootstrapped(true);
    }, [
        forceOnboarding,
        initialOnboarding,
        isAuthenticated,
        subjects,
    ]);
    useEffect(() => {
        const interests = onboardingData.learningInterests ?? [];

        if (!interests.length) {
            setTrialSubjectSlug(null);
            return;
        }

        setTrialSubjectSlug((prev) => {
            if (prev && interests.includes(prev)) return prev;
            return interests[0] ?? null;
        });
    }, [onboardingData.learningInterests]);

    useEffect(() => {
        if (!pendingLocaleSwitch?.locale || !pathname) return;

        const timer = window.setTimeout(() => {
            const query = searchParams.toString();
            const href = query ? `${pathname}?${query}` : pathname;

            router.replace(href as any, {
                locale: pendingLocaleSwitch.locale as any,
            });
        }, 220);

        return () => window.clearTimeout(timer);
    }, [pendingLocaleSwitch, router, pathname, searchParams]);

    const selectedTrialSubjects = useMemo(() => {
        const selected = new Set(onboardingData.learningInterests);
        return subjects.filter((s) => selected.has(s.slug));
    }, [subjects, onboardingData.learningInterests]);

    const homeDepartmentSubjects = useMemo(
        () =>
            selectDepartmentHomeSubjects(
                subjects,
                onboardingData.learnerDepartments,
            ),
        [subjects, onboardingData.learnerDepartments],
    );

    const homeSubjectShelf = useMemo(
        () =>
            buildHomeSubjectShelf(
                homeDepartmentSubjects,
                onboardingData.learningInterests,
            ),
        [homeDepartmentSubjects, onboardingData.learningInterests],
    );

    const departmentHomeExperiences = useMemo(
        () =>
            resolveDepartmentHomeExperiences(
                onboardingData.learnerDepartments,
                {
                    learnerEnabled: onboardingData.useMode !== "teacher",
                },
            ),
        [onboardingData.learnerDepartments, onboardingData.useMode],
    );

    const showCodingHomeContent =
        departmentHomeExperiences.includes("computer-science");
    const visibleLatestChallenge = showCodingHomeContent
        ? latestChallenge
        : null;

    const hasCurrentHomeSubjects = homeSubjectShelf.some(
        (item) => item.kind === "current",
    );

    const welcomeText = useMemo(
        () =>
            buildWelcomeMessage(
                onboardingData,
                completed,
                subjects,
                t,
                resolve,
                locale,
            ),
        [onboardingData, completed, subjects, t, resolve, locale],
    );

    const interestSummary = useMemo(() => {
        if (!onboardingData.learningInterests.length) {
            return t("interestSummary.empty", { appName: APP_NAME });
        }

        return t("interestSummary.focused", {
            interests: formatList(
                locale,
                onboardingData.learningInterests.map((slug) =>
                    titleFromSlug(slug, subjects, resolve),
                ),
            ),
        });
    }, [onboardingData.learningInterests, subjects, t, resolve, locale]);

    const canStartTrial = Boolean(
        !isAuthenticated &&
        trialSubjectSlug &&
        onboardingData.level,
    );

    const buildDepartmentSelections = (data: OnboardingData) => [
        ...data.learnerDepartments.map((departmentKey) => ({
            departmentKey,
            context: "learner" as const,
        })),
        ...data.teacherDepartments.map((departmentKey) => ({
            departmentKey,
            context: "teacher" as const,
        })),
    ];

    const persistOnboardingDraft = async (data: OnboardingData) => {
        await saveOnboarding({
            useMode: data.useMode || undefined,
            learnerAffiliation: data.learnerAffiliation || undefined,
            teacherAffiliation: data.teacherAffiliation || undefined,
            departmentSelections: buildDepartmentSelections(data),
            preferredLanguage: data.preferredLanguage || undefined,
            learningInterests: data.learningInterests,
            level: data.level || undefined,
            studyTime: data.studyTime || undefined,
        });
    };

    const persistOnboardingState = async (data: OnboardingData) => {
        await saveOnboarding({
            useMode: data.useMode || undefined,
            learnerAffiliation: data.learnerAffiliation || undefined,
            teacherAffiliation: data.teacherAffiliation || undefined,
            departmentSelections: buildDepartmentSelections(data),
            preferredLanguage: data.preferredLanguage || undefined,
            learningInterests: data.learningInterests,
            level: data.level || undefined,
            studyTime: data.studyTime || undefined,
            discoverySource: data.discoverySource || undefined,
            completed: true,
        });
    };

    const handleLocaleChange = React.useCallback(
        ({
             nextLocale,
             nextData,
             stepIndex,
         }: {
            nextLocale: string;
            nextData: OnboardingData;
            stepIndex: number;
        }) => {
            if (nextLocale === locale) return;

            setCompleted(false);
            setSkipped(false);
            setOnboardingData(nextData);
            setResumeStepIndex(stepIndex);
            setShowOnboarding(true);
            setBubbleCollapsed(false);

            saveStoredOnboarding(false, nextData, stepIndex, true);

            setPendingLocaleSwitch({
                locale: nextLocale,
                label: mapLanguageLabel(nextData.preferredLanguage, t),
            });
        },
        [locale, t],
    );

    const beginTrial = async (opts?: {
        subject?: string | null;
        level?: string | null;
    }) => {
        const subject = opts?.subject ?? trialSubjectSlug;
        const level = (opts?.level ?? onboardingData.level) || "beginner";

        if (!subject) {
            setTrialErr(t("trial.chooseSubjectError"));
            return;
        }

        const nextLocale = onboardingData.preferredLanguage
            ? mapNextLocale(onboardingData.preferredLanguage, locale)
            : locale;

        redirectingRef.current = false;
        setTrialBusy(true);
        setTrialErr(null);

        try {
            if (onboardingData.preferredLanguage) {
                persistLocale(nextLocale);
            }

            const out = await startTrialSession({
                subject,
                level,
                locale: nextLocale,
            });

            if (typeof window !== "undefined") {
                window.sessionStorage.setItem(TRIAL_LAST_SESSION_KEY, out.sessionId);
            }

            const href = buildTrialHref({
                locale: nextLocale,
                sessionId: out.sessionId,
                subject,
                level,
                status: out.status,
                completed: out.completed,
            });

            redirectToTrial(href);
            return;
        } catch (err) {
            console.error(err);
            setTrialErr(t("trial.startError"));
            redirectingRef.current = false;
            setTrialBusy(false);
        }
    };

    const handleFinish = async (data: OnboardingData) => {
        const nextLocale = data.preferredLanguage
            ? mapNextLocale(data.preferredLanguage, locale)
            : locale;

        const finishTrialSubject =
            trialSubjectSlug ?? data.learningInterests[0] ?? null;

        setTrialErr(null);
        setSkipped(false);

        if (data.preferredLanguage) {
            persistLocale(nextLocale);
        }

        if (data.themePreference) {
            applyThemeChoice(data.themePreference);
        }

        saveStoredOnboarding(true, data, 0, false);
        setOnboardingData(data);

        try {
            await persistOnboardingState(data);

            if (isAuthenticated) {
                setCompleted(true);
                setShowOnboarding(false);
                setBubbleCollapsed(true);
                setResumeStepIndex(0);

                if (completionHref && typeof window !== "undefined") {
                    window.location.assign(completionHref);
                }
                return;
            }

            const shouldAutoStartTrial =
                data.trialIntent === "now" &&
                Boolean(finishTrialSubject) &&
                Boolean(data.level);

            if (shouldAutoStartTrial && finishTrialSubject) {
                redirectingRef.current = false;
                setTrialBusy(true);

                const subject = finishTrialSubject;
                const level = data.level || "beginner";

                const out = await startTrialSession({
                    subject,
                    level,
                    locale: nextLocale,
                });

                const href = buildTrialHref({
                    locale: nextLocale,
                    sessionId: out.sessionId,
                    subject,
                    level,
                    status: out.status,
                    completed: out.completed,
                });

                redirectToTrial(href);
                return;
            }

            setCompleted(true);
            setShowOnboarding(false);
            setBubbleCollapsed(true);
            setResumeStepIndex(0);
        } catch (err) {
            console.error("Failed to finish onboarding", err);
            setCompleted(true);
            setShowOnboarding(false);
            setBubbleCollapsed(true);
            setResumeStepIndex(0);
        } finally {
            if (!redirectingRef.current) {
                setTrialBusy(false);
            }
        }
    };

    // rename your page-level skip handler

    const handleSkipAll = async () => {
        setShowOnboarding(false);
        setBubbleCollapsed(true);
        setResumeStepIndex(0);
        setSkipped(true);
        saveStoredOnboarding(false, onboardingData, 0, false);

        if (typeof window !== "undefined") {
            window.localStorage.setItem(DISMISSED_KEY, "1");
        }

        try {
            await saveOnboarding({ skipped: true });
            if (isAuthenticated && completionHref && typeof window !== "undefined") {
                window.location.assign(completionHref);
            }
        } catch (err) {
            console.error("Failed to persist skipped onboarding", err);
        }
    };

    const handleStartTrial = async () => {
        try {
            await persistOnboardingState(onboardingData);
        } catch (err) {
            console.error("Failed to persist onboarding before trial", err);
        }

        await beginTrial();
    };

// 4) replace reopenAssistant with this simpler version

    const reopenAssistant = () => {
        if (isAuthenticated && typeof window !== "undefined") {
            const onboardingUrl = new URL(
                `/${encodeURIComponent(locale)}/onboarding`,
                window.location.origin,
            );
            onboardingUrl.searchParams.set("edit", "1");
            onboardingUrl.searchParams.set("returnTo", window.location.href);
            window.location.assign(onboardingUrl.toString());
            return;
        }

        openOnboardingFlow();
    };

    const handleGuestPracticeEntry = async () => {
        if (!canStartTrial) {
            reopenAssistant();
            return;
        }

        await handleStartTrial();
    };

    useEffect(() => {
        if (
            !bootstrapped ||
            !practiceEntryRequested ||
            practiceEntryHandledRef.current
        ) {
            return;
        }

        // Wait for the stored subject choice to hydrate before deciding that
        // the learner needs onboarding again.
        if (
            !isAuthenticated &&
            completed &&
            onboardingData.learningInterests.length > 0 &&
            onboardingData.level &&
            !trialSubjectSlug
        ) {
            return;
        }

        practiceEntryHandledRef.current = true;

        if (isAuthenticated) {
            router.replace(buildPracticeEntryHref(true) as any);
            return;
        }

        if (typeof window !== "undefined") {
            nextRouter.replace(removePracticeEntryIntent(window.location.href), {
                scroll: false,
            });
        }

        void handleGuestPracticeEntry();
    }, [
        bootstrapped,
        canStartTrial,
        completed,
        isAuthenticated,
        onboardingData.learningInterests.length,
        onboardingData.level,
        nextRouter,
        practiceEntryRequested,
        router,
        trialSubjectSlug,
    ]);

    useEffect(() => {
        if (!practiceEntryRequested) {
            practiceEntryHandledRef.current = false;
        }
    }, [practiceEntryRequested]);

    const mustStayOnboarding =
        !skipped && !completed;





    // 5) replace these booleans

    const showOnboardingGate =
        bootstrapped && (showOnboarding || Boolean(pendingLocaleSwitch));

    // Keep bootstrap readiness for existing effects, but make the real
    // marketing homepage the server-rendered/default public surface.
    const showHomeContent = !showOnboardingGate;

    const showChrome = showHomeContent;

    const showFloatingAssistant =
        showHomeContent &&
        !isAuthenticated &&
        (completed || skipped);

    const activeOverlay = pendingLocaleSwitch
        ? {
            mode: "locale" as const,
            title: t(
                "localeSwitch.overlayTitle",
                undefined,
                "Updating your language.",
            ),
            description: t(
                "localeSwitch.overlayDescription",
                { appName: APP_NAME },
                "Reloading your current step with the right translations.",
            ),
            statusLabel: pendingLocaleSwitch.label,
        }
        : trialBusy
            ? {
                mode: "trial" as const,
                title: t("trial.overlayTitle"),
                description: t("trial.overlayDescription"),
                statusLabel: undefined,
            }
            : null;

    return (
        <>
            {showChrome ? (
                <HeaderSlick
                    brand={APP_NAME}
                    badge={t("common.mvp")}
                    learnerDepartmentIds={onboardingData.learnerDepartments}
                />
            ) : null}

            <PageShell>
                <section className="relative overflow-hidden">
                    <PageContainer>
                        <AnimatePresence mode="wait">
                            {showOnboardingGate ? (
                                <motion.div
                                    key="gate-only"
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -10 }}
                                    transition={{ duration: 0.28 }}
                                    className="mx-auto max-w-[760px]"
                                >
                                    <Surface className="p-4 sm:p-5 lg:p-6">
                                        <div className="mx-auto max-w-[520px] text-center">
                                            <SectionKicker>{t("gate.kicker")}</SectionKicker>
                                            <h1 className="mt-2 text-[26px] font-semibold tracking-tight sm:text-[34px]">
                                                {t("gate.title", { appName: APP_NAME })}
                                            </h1>
                                            <p className="mt-3 text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.86)]">
                                                {t("gate.description", { appName: APP_NAME })}
                                            </p>
                                        </div>

                                        <div className="mt-6">

                                            {isAuthenticated ? (
                                                <OnboardingPanel
                                                    data={onboardingData}
                                                    setData={setOnboardingData}
                                                    onSkipAll={handleSkipAll}
                                                    onFinish={handleFinish}
                                                    onProgress={persistOnboardingDraft}
                                                    subjectOptions={subjects}
                                                    locale={locale}
                                                    onThemeSelect={applyThemeChoice}
                                                    isAuthenticated={isAuthenticated}
                                                    initialStepIndex={resumeStepIndex}
                                                    onRequestLocaleChange={handleLocaleChange}
                                                    busy={Boolean(pendingLocaleSwitch)}
                                                />
                                            ) : (
                                                <PreAuthEntryPanel
                                                    onNewUser={handleNewUserAuth}
                                                    onReturningUser={handleReturningUserAuth}
                                                />
                                            )}
                                        </div>
                                    </Surface>
                                </motion.div>
                            ) : showHomeContent ? (
                                <motion.div
                                    key="full-home"
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -10 }}
                                    transition={{ duration: 0.32 }}
                                    className="grid gap-4 lg:gap-6"
                                >
                                    <Surface className="relative overflow-visible p-4 sm:p-5 lg:p-6">
                                        <div
                                            className={cn(
                                                "grid items-center gap-8 xl:gap-8",
                                                visibleLatestChallenge
                                                    ? "xl:grid-cols-[minmax(220px,0.78fr)_minmax(0,1.42fr)_minmax(220px,0.8fr)]"
                                                    : "xl:grid-cols-[minmax(0,1.05fr)_minmax(220px,0.95fr)] xl:gap-10",
                                            )}
                                        >
                                            {visibleLatestChallenge ? (
                                                <div className="order-2 self-start xl:order-1">
                                                    <LatestChallengeCard challenge={visibleLatestChallenge} />
                                                </div>
                                            ) : null}

                                            <div
                                                className={cn(
                                                    "min-w-0",
                                                    visibleLatestChallenge
                                                        ? "order-1 xl:order-2"
                                                        : "order-2 xl:order-1",
                                                )}
                                            >
                                                <SectionKicker>{t("hero.kicker")}</SectionKicker>

                                                <motion.h1
                                                    initial={{ opacity: 0, y: 14 }}
                                                    animate={{ opacity: 1, y: 0 }}
                                                    transition={{ duration: 0.5 }}
                                                    className={cn(
                                                        "mt-2 max-w-4xl text-3xl font-semibold tracking-tight sm:text-4xl",
                                                        visibleLatestChallenge ? "lg:text-[2.65rem]" : "lg:text-5xl",
                                                    )}
                                                    style={{ color: "rgb(var(--ui-text) / 0.96)" }}
                                                >
                                                    {t("hero.title", { appName: APP_NAME })}
                                                </motion.h1>

                                                <motion.p
                                                    initial={{ opacity: 0, y: 14 }}
                                                    animate={{ opacity: 1, y: 0 }}
                                                    transition={{ delay: 0.08, duration: 0.5 }}
                                                    className="mt-3 max-w-3xl text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.86)] sm:text-[15px] sm:leading-7"
                                                >
                                                    {completed
                                                        ? welcomeText
                                                        : t("hero.descriptionFresh", { appName: APP_NAME })}
                                                </motion.p>

                                                {completed &&
                                                !isAuthenticated &&
                                                selectedTrialSubjects.length > 0 ? (
                                                    <motion.div
                                                        initial={{ opacity: 0, y: 14 }}
                                                        animate={{ opacity: 1, y: 0 }}
                                                        transition={{ delay: 0.12, duration: 0.5 }}
                                                        className="mt-5 space-y-2"
                                                    >
                                                        <div className="ui-kicker">
                                                            {t("hero.chooseSubject")}
                                                        </div>

                                                        <TrialSubjectChooser
                                                            subjects={selectedTrialSubjects}
                                                            selected={trialSubjectSlug}
                                                            onSelect={setTrialSubjectSlug}
                                                        />
                                                    </motion.div>
                                                ) : null}

                                                <motion.div
                                                    initial={{ opacity: 0, y: 14 }}
                                                    animate={{ opacity: 1, y: 0 }}
                                                    transition={{ delay: 0.16, duration: 0.5 }}
                                                    className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap"
                                                >
                                                    {isAuthenticated || completed ? (
                                                        <LearningEntryButton
                                                            isAuthenticated={isAuthenticated}
                                                            continueLabel={t("hero.continueLesson")}
                                                            startLabel={t("hero.startLearning")}
                                                            guestLabel={t("hero.exploreLessons")}
                                                            loadingText={t("hero.learningOpening")}
                                                            icon={<ArrowRight className="size-4" />}
                                                            className={cn(buttonClass("primary"), "h-9 gap-2 sm:w-auto")}
                                                        />
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className={cn(buttonClass("primary"), "h-9 gap-2 sm:w-auto")}
                                                            onClick={reopenAssistant}
                                                        >
                                                            {t("hero.openGuide")}
                                                            <ArrowRight className="size-4" />
                                                        </button>
                                                    )}

                                                    <NavButton
                                                        href={buildStudentAppHref({
                                                            pathname: "/catalogs",
                                                            locale,
                                                        })}
                                                        prefetch
                                                        className={cn(buttonClass("secondary"), "h-9 sm:w-auto")}
                                                    >
                                                        {t("hero.exploreSubjects")}
                                                    </NavButton>

                                                    <button
                                                        type="button"
                                                        onClick={reopenAssistant}
                                                        className={cn(buttonClass("secondary"), "h-9 sm:w-auto")}
                                                    >
                                                        {completed || skipped || isAuthenticated
                                                            ? t("hero.editPreferences")
                                                            : t("hero.editAnswers")}
                                                    </button>
                                                </motion.div>

                                                {trialErr ? (
                                                    <div className="mt-3 text-sm text-[rgb(var(--ui-danger)/1)]">
                                                        {trialErr}
                                                    </div>
                                                ) : null}

                                                {completed ? (
                                                    <div className="mt-4 ui-meta">
                                                        {t("hero.currentTheme", {
                                                            theme: mapThemeLabel(
                                                                onboardingData.themePreference || resolvedTheme || "",
                                                                t,
                                                            ),
                                                        })}
                                                    </div>
                                                ) : null}
                                            </div>

                                            <div
                                                className={cn(
                                                    visibleLatestChallenge
                                                        ? "order-3 xl:order-3"
                                                        : "order-1 xl:order-2",
                                                )}
                                            >
                                                <motion.div
                                                    initial={{ opacity: 0, scale: 0.98 }}
                                                    animate={{ opacity: 1, scale: 1 }}
                                                    transition={{ duration: 0.5 }}
                                                    className="relative mx-auto w-full max-w-[280px]"
                                                >
                                                    <div className="space-y-3">
                                                        {!bubbleCollapsed ? (
                                                            <AvatarWithQuestion
                                                                text={welcomeText}
                                                                speaking={!completed}
                                                                side="right"
                                                            />
                                                        ) : (
                                                            <div className="flex justify-center">
                                                                <AiTutorAvatar speaking={false} size="lg" label={t("common.guide")} />
                                                            </div>
                                                        )}

                                                        <SoftPanel className="ui-surface p-4">
                                                            <div className="flex flex-col gap-3">
                                                                <div className="min-w-0">
                                                                    <div className="ui-title-sm">
                                                                        {completed
                                                                            ? t("guideCard.personalized")
                                                                            : t("guideCard.ready")}
                                                                    </div>
                                                                    <p className="mt-1 text-sm leading-6 text-[rgb(var(--ui-text-muted)/0.84)]">
                                                                        {interestSummary}
                                                                    </p>
                                                                </div>

                                                            </div>
                                                        </SoftPanel>
                                                    </div>
                                                </motion.div>
                                            </div>
                                        </div>
                                    </Surface>

                                    <DepartmentExperienceSection
                                        experienceIds={departmentHomeExperiences}
                                        renderers={{
                                            "computer-science": (
                                                <HomeIdeDemo
                                                    kicker={t(
                                                        "ideDemo.kicker",
                                                        undefined,
                                                        "Inside ZoeSkoul",
                                                    )}
                                                    title={t(
                                                        "ideDemo.title",
                                                        undefined,
                                                        "Learn by doing, right inside the workspace",
                                                    )}
                                                    description={t(
                                                        "ideDemo.description",
                                                        { appName: APP_NAME },
                                                        "Write code, query data, work in the terminal, and get immediate guidance from your AI tutor—all without leaving the lesson.",
                                                    )}
                                                />
                                            ),
                                            languages: (
                                                <LanguageExperienceDemo
                                                    kicker={t("languageDemo.kicker", undefined, "Languages")}
                                                    title={t("languageDemo.title", undefined, "Learn by listening and speaking")}
                                                    description={t(
                                                        "languageDemo.description",
                                                        undefined,
                                                        "Hear natural phrases, answer out loud, and build vocabulary with immediate feedback.",
                                                    )}
                                                    conversationLabel={t("languageDemo.conversationLabel", undefined, "Conversation practice")}
                                                    listenLabel={t("languageDemo.listenLabel", undefined, "Listen")}
                                                    learnerLabel={t("languageDemo.learnerLabel", undefined, "You")}
                                                    prompt={t("languageDemo.prompt", undefined, "Bonjou! Kijan ou ye?")}
                                                    response={t("languageDemo.response", undefined, "Mwen byen, mèsi.")}
                                                    feedback={t("languageDemo.feedback", undefined, "Clear response")}
                                                    vocabularyLabel={t("languageDemo.vocabularyLabel", undefined, "Vocabulary")}
                                                    firstTerm={t("languageDemo.firstTerm", undefined, "bonjou")}
                                                    firstMeaning={t("languageDemo.firstMeaning", undefined, "hello")}
                                                    secondTerm={t("languageDemo.secondTerm", undefined, "mèsi")}
                                                    secondMeaning={t("languageDemo.secondMeaning", undefined, "thank you")}
                                                />
                                            ),
                                        }}
                                    />

                                    <HomePracticeCard
                                        isAuthenticated={isAuthenticated}
                                        isSubscriber={isSubscriber}
                                        dailyTargetCount={dailyPracticeTargetCount}
                                        busy={trialBusy}
                                        onGuestStart={handleGuestPracticeEntry}
                                    />

                                    <Surface className="p-4 sm:p-5 lg:p-6">
                                        <div className="max-w-2xl">
                                            <SectionKicker>{t("highlights.kicker")}</SectionKicker>
                                            <SectionTitle>{t("highlights.title")}</SectionTitle>
                                            <SectionLead>
                                                {t("highlights.description", { appName: APP_NAME })}
                                            </SectionLead>
                                        </div>

                                        <div className="mt-6">
                                            <PersonalizedHighlights data={onboardingData} />
                                        </div>
                                    </Surface>

                                    <Surface className="p-4 sm:p-5 lg:p-6">
                                        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                                            <div>
                                                <SectionKicker>{t("recommended.kicker")}</SectionKicker>
                                                <SectionTitle>
                                                    {t(
                                                        hasCurrentHomeSubjects
                                                            ? "recommended.titleWithCurrent"
                                                            : "recommended.title",
                                                    )}
                                                </SectionTitle>
                                            </div>

                                            <Link
                                                href={buildStudentAppHref({
                                                            pathname: "/catalogs",
                                                            locale,
                                                        })}
                                                className="inline-flex items-center gap-2 text-sm font-medium text-[rgb(var(--ui-text)/0.96)] transition-opacity hover:opacity-70"
                                            >
                                                {t("recommended.viewAll")}
                                                <ChevronRight className="size-4" />
                                            </Link>
                                        </div>

                                        <div className="mt-6">
                                            <SubjectGrid
                                                items={homeSubjectShelf}
                                                locale={locale}
                                            />
                                        </div>
                                    </Surface>
                                </motion.div>
                            ) : null}
                        </AnimatePresence>
                    </PageContainer>
                </section>

                {showFloatingAssistant ? (
                    <div className="fixed bottom-4 right-4 z-50 sm:bottom-6 sm:right-6">
                        <motion.button
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            whileHover={reduceMotion ? undefined : { y: -2 }}
                            type="button"
                            onClick={reopenAssistant}
                            className="ui-page-surface flex items-center gap-3 rounded-full px-3 py-3 sm:px-4"
                        >
                            <div className="flex size-9 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-700 dark:bg-emerald-300/10 dark:text-emerald-200">
                                <MessageCircleMore className="size-4" />
                            </div>

                            <div className="hidden text-left sm:block">
                                <div className="text-sm font-medium text-[rgb(var(--ui-text)/0.96)]">
                                    {t("floatingAssistant.title")}
                                </div>
                                <div className="ui-meta">
                                    {t("floatingAssistant.subtitle")}
                                </div>
                            </div>
                        </motion.button>
                    </div>
                ) : null}
            </PageShell>

            <RedirectOverlay
                open={Boolean(activeOverlay)}
                mode={activeOverlay?.mode ?? "trial"}
                title={activeOverlay?.title ?? ""}
                description={activeOverlay?.description}
                statusLabel={activeOverlay?.statusLabel}
            />

            {showChrome ? <FooterSlick /> : null}
        </>
    );
}