import type { TranslationKey } from "@/i18n";
import { AGENT_DEFAULT_SKILLS } from "./agent-default-skills";
import type { RemoteAgentConfig } from "@/types/agent-registry";

const sl = {
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function AssistantIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z"
        stroke={c} strokeWidth="1.5" {...sl}
      />
      <circle cx="8.5" cy="11" r="1" fill={c} />
      <circle cx="12" cy="11" r="1" fill={c} />
      <circle cx="15.5" cy="11" r="1" fill={c} />
    </svg>
  );
}

export function BidIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M14 2v6h6" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M16 13H8M16 17H8M10 9H8" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

export function LegalIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2L3 7v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V7l-9-5z" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M9 12l2 2 4-4" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

export function PolicyIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="3" stroke={c} strokeWidth="1.5" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

export function HRIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="9" cy="7" r="3" stroke={c} strokeWidth="1.5" />
      <path d="M3 21v-2a4 4 0 014-4h4a4 4 0 014 4v2" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M16 3.13a4 4 0 010 7.75" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M21 21v-2a4 4 0 00-3-3.87" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

export function FinanceIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

export function BusinessIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M18 20V10M12 20V4M6 20v-6" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

export interface AgentData {
  id: string;
  titleKey: TranslationKey;
  descKey: TranslationKey;
  iconBg: string;
  iconColor: string;
  icon: React.ComponentType<{ c: string }>;
  members: number;
  online: boolean;
  defaultSkills: string[];
}

/** Fallback icon for remote agents when icon URL cannot be rendered as SVG component */
export const FALLBACK_ICON = AssistantIcon;

/**
 * Convert a remote agent config to the UI AgentData shape.
 * title/description fields from remote config are i18n keys resolved by t().
 */
export function remoteConfigToAgentData(cfg: RemoteAgentConfig): AgentData {
  return {
    id: cfg.id,
    titleKey: (cfg.config.title['zh'] || cfg.id) as TranslationKey,
    descKey: (cfg.config.description['zh'] || '') as TranslationKey,
    iconBg: 'rgba(107, 114, 128, 0.1)',
    iconColor: '#6B7280',
    icon: FALLBACK_ICON,
    members: 0,
    online: true,
    defaultSkills: cfg.config.defaultSkills,
  };
}

/** @deprecated Use useAgentRegistry() hook + remoteConfigToAgentData() instead */
export const agents: AgentData[] = [
  {
    id: "general",
    titleKey: "chat.yiAssistant",
    descKey: "agents.assistant.desc",
    iconBg: "rgba(59, 130, 246, 0.1)",
    iconColor: "#3B82F6",
    icon: AssistantIcon,
    members: 0,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["general"] ?? [],
  },
  {
    id: "bid",
    titleKey: "agents.bid.title",
    descKey: "agents.bid.desc",
    iconBg: "rgba(59, 130, 246, 0.1)",
    iconColor: "#3B82F6",
    icon: BidIcon,
    members: 5,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["bid"] ?? [],
  },
  {
    id: "legal",
    titleKey: "agents.legal.title",
    descKey: "agents.legal.desc",
    iconBg: "rgba(139, 92, 246, 0.1)",
    iconColor: "#8B5CF6",
    icon: LegalIcon,
    members: 5,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["legal"] ?? [],
  },
  {
    id: "policy",
    titleKey: "agents.policy.title",
    descKey: "agents.policy.desc",
    iconBg: "rgba(16, 185, 129, 0.1)",
    iconColor: "#10B981",
    icon: PolicyIcon,
    members: 5,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["policy"] ?? [],
  },
  {
    id: "hr",
    titleKey: "agents.hr.title",
    descKey: "agents.hr.desc",
    iconBg: "rgba(249, 115, 22, 0.1)",
    iconColor: "#F97316",
    icon: HRIcon,
    members: 5,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["hr"] ?? [],
  },
  {
    id: "finance",
    titleKey: "agents.finance.title",
    descKey: "agents.finance.desc",
    iconBg: "rgba(239, 68, 68, 0.1)",
    iconColor: "#EF4444",
    icon: FinanceIcon,
    members: 5,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["finance"] ?? [],
  },
  {
    id: "business",
    titleKey: "agents.business.title",
    descKey: "agents.business.desc",
    iconBg: "rgba(20, 184, 166, 0.1)",
    iconColor: "#14B8A6",
    icon: BusinessIcon,
    members: 5,
    online: true,
    defaultSkills: AGENT_DEFAULT_SKILLS["business"] ?? [],
  },
];

/** Set of all valid agent IDs from the local catalog. */
export const VALID_AGENT_IDS = new Set(agents.map((a) => a.id));

export function getAgentById(id: string): AgentData | undefined {
  return agents.find((a) => a.id === id);
}
