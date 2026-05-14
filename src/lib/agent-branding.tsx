'use client';

/**
 * Shared agent visual branding — colors and fallback icons by agent name.
 * All components that render agent badges/icons should import from here.
 */

// ── SVG Icon Components ──

function AssistantIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z" stroke={c} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="8.5" cy="11" r="1" fill={c} /><circle cx="12" cy="11" r="1" fill={c} /><circle cx="15.5" cy="11" r="1" fill={c} />
    </svg>
  );
}

function PersonIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="8" r="3.5" stroke={c} strokeWidth="1.5" />
      <path d="M5 20v-1a7 7 0 0114 0v1" stroke={c} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function ShieldIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3l8 4v5c0 5.25-3.4 9.74-8 11-4.6-1.26-8-5.75-8-11V7l8-4z" stroke={c} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 12l2 2 4-4" stroke={c} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RadarIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke={c} strokeWidth="1.5" />
      <circle cx="12" cy="12" r="5" stroke={c} strokeWidth="1.5" />
      <circle cx="12" cy="12" r="1" fill={c} />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3" stroke={c} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function ChartIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M18 20V10M12 20V4M6 20v-6" stroke={c} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TerminalIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" stroke={c} strokeWidth="1.5" />
      <path d="M7 10l3 3-3 3" stroke={c} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13 16h4" stroke={c} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

// ── Shared Branding Maps ──

export interface AgentBranding {
  bg: string;
  color: string;
  icon: React.ComponentType<{ c: string }>;
}

const DEFAULT_BRANDING: AgentBranding = {
  bg: 'rgba(107, 114, 128, 0.1)',
  color: '#6B7280',
  icon: PersonIcon,
};

export const AGENT_BRANDING: Record<string, AgentBranding> = {
  general: { bg: 'rgba(59, 130, 246, 0.1)', color: '#3B82F6', icon: AssistantIcon },
  bid:     { bg: 'rgba(59, 130, 246, 0.1)', color: '#3B82F6', icon: ChartIcon },
  legal:   { bg: 'rgba(139, 92, 246, 0.1)', color: '#8B5CF6', icon: ShieldIcon },
  policy:  { bg: 'rgba(16, 185, 129, 0.1)', color: '#10B981', icon: RadarIcon },
  hr:      { bg: 'rgba(249, 115, 22, 0.1)', color: '#F97316', icon: PersonIcon },
  finance: { bg: 'rgba(239, 68, 68, 0.1)',  color: '#EF4444', icon: ChartIcon },
  business:{ bg: 'rgba(20, 184, 166, 0.1)', color: '#14B8A6', icon: ChartIcon },
  devops:  { bg: 'rgba(99, 102, 241, 0.1)', color: '#6366F1', icon: TerminalIcon },
};

/** Get branding for an agent by name, with sensible defaults. */
export function getAgentBranding(name: string): AgentBranding {
  return AGENT_BRANDING[name] ?? DEFAULT_BRANDING;
}
