"use client";

import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import type { TranslationKey } from "@/i18n";

/* ─── Agent-type icons (24×24 viewBox) ──────────────── */
const sl = {
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function BidIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M14 2v6h6" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M16 13H8M16 17H8M10 9H8" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

function LegalIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2L3 7v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V7l-9-5z" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M9 12l2 2 4-4" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

function PolicyIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="3" stroke={c} strokeWidth="1.5" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

function HRIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="9" cy="7" r="3" stroke={c} strokeWidth="1.5" />
      <path d="M3 21v-2a4 4 0 014-4h4a4 4 0 014 4v2" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M16 3.13a4 4 0 010 7.75" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M21 21v-2a4 4 0 00-3-3.87" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

function FinanceIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

function BusinessIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M18 20V10M12 20V4M6 20v-6" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

/* ─── Agent card data ─────────────────────────────────── */

interface AgentData {
  titleKey: TranslationKey;
  descKey: TranslationKey;
  iconBg: string;
  iconColor: string;
  icon: React.ComponentType<{ c: string }>;
  members: number;
}

const agents: AgentData[] = [
  {
    titleKey: "agents.bid.title",
    descKey: "agents.bid.desc",
    iconBg: "rgba(59, 130, 246, 0.1)",
    iconColor: "#3B82F6",
    icon: BidIcon,
    members: 5,
  },
  {
    titleKey: "agents.legal.title",
    descKey: "agents.legal.desc",
    iconBg: "rgba(139, 92, 246, 0.1)",
    iconColor: "#8B5CF6",
    icon: LegalIcon,
    members: 5,
  },
  {
    titleKey: "agents.policy.title",
    descKey: "agents.policy.desc",
    iconBg: "rgba(16, 185, 129, 0.1)",
    iconColor: "#10B981",
    icon: PolicyIcon,
    members: 5,
  },
  {
    titleKey: "agents.hr.title",
    descKey: "agents.hr.desc",
    iconBg: "rgba(249, 115, 22, 0.1)",
    iconColor: "#F97316",
    icon: HRIcon,
    members: 5,
  },
  {
    titleKey: "agents.finance.title",
    descKey: "agents.finance.desc",
    iconBg: "rgba(239, 68, 68, 0.1)",
    iconColor: "#EF4444",
    icon: FinanceIcon,
    members: 5,
  },
  {
    titleKey: "agents.business.title",
    descKey: "agents.business.desc",
    iconBg: "rgba(20, 184, 166, 0.1)",
    iconColor: "#14B8A6",
    icon: BusinessIcon,
    members: 5,
  },
];

/* ─── Page ────────────────────────────────────────────── */

export default function AgentsPage() {
  const { t } = useTranslation();

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-muted/30">
      <div className="mx-auto w-full max-w-5xl px-8 py-8">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-foreground">
            {t("agents.title")}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("agents.subtitle")}
          </p>
        </div>

        {/* Card Grid */}
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {agents.map((agent) => {
            const IconComp = agent.icon;
            return (
              <div
                key={agent.titleKey}
                role="button"
                tabIndex={0}
                aria-label={t(agent.titleKey)}
                className={cn(
                  "group cursor-pointer rounded-2xl border bg-card p-6 shadow-sm",
                  "transition-[shadow,transform] duration-200 ease-out",
                  "hover:-translate-y-0.5 hover:shadow-md",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  "motion-reduce:transition-none motion-reduce:hover:translate-y-0",
                )}
              >
                <div className="flex items-start gap-4">
                  {/* Icon */}
                  <div
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                    style={{ backgroundColor: agent.iconBg }}
                  >
                    <IconComp c={agent.iconColor} />
                  </div>

                  {/* Text */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-foreground">
                        {t(agent.titleKey)}
                      </h2>
                      {/* lint-allow-raw-color: semantic "online" status indicator */}
                      <span
                        className="flex items-center gap-1 text-xs"
                        style={{ color: "#10B981" }}
                      >
                        <span
                          className="inline-block h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: "#10B981" }}
                        />
                        {t("agents.online")}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(agent.descKey)}
                    </p>
                  </div>
                </div>

                {/* Members */}
                <div className="mt-4 flex items-center justify-end gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    +{agent.members}
                  </span>
                  <div className="flex -space-x-1.5">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <span
                        key={i}
                        className="inline-block h-5 w-5 rounded-full border-2 border-card bg-muted-foreground/20"
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
