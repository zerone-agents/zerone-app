'use client';

import type { Icon } from '@/components/ui/icon';
import { resolveIcon } from '@/components/ui/dynamic-icon';
import {
  ChartBar,
  ChatCircleDots,
  Crosshair,
  ShieldCheck,
  Terminal,
  UserCircle,
} from '@/components/ui/icon';

export interface AgentBranding {
  bg: string;
  color: string;
  icon: Icon;
}

const DEFAULT_BRANDING: AgentBranding = {
  bg: 'rgba(107, 114, 128, 0.1)',
  color: '#6B7280',
  icon: UserCircle,
};

const AGENT_BRANDING: Record<string, AgentBranding> = {
  general: { bg: 'rgba(59, 130, 246, 0.1)', color: '#3B82F6', icon: ChatCircleDots },
  bid:     { bg: 'rgba(59, 130, 246, 0.1)', color: '#3B82F6', icon: ChartBar },
  legal:   { bg: 'rgba(139, 92, 246, 0.1)', color: '#8B5CF6', icon: ShieldCheck },
  policy:  { bg: 'rgba(16, 185, 129, 0.1)', color: '#10B981', icon: Crosshair },
  hr:      { bg: 'rgba(249, 115, 22, 0.1)', color: '#F97316', icon: UserCircle },
  finance: { bg: 'rgba(239, 68, 68, 0.1)',  color: '#EF4444', icon: ChartBar },
  business:{ bg: 'rgba(20, 184, 166, 0.1)', color: '#14B8A6', icon: ChartBar },
  devops:  { bg: 'rgba(99, 102, 241, 0.1)', color: '#6366F1', icon: Terminal },
};

export function getAgentBranding(name: string): AgentBranding {
  return AGENT_BRANDING[name] ?? DEFAULT_BRANDING;
}

export interface AgentIconConfig {
  iconName?: string;
  iconBgColor?: string;
  iconColor?: string;
}

export function getAgentVisualBranding(agentId: string, config?: AgentIconConfig): AgentBranding {
  const local = AGENT_BRANDING[agentId] ?? DEFAULT_BRANDING;

  if (!config) return local;

  return {
    // lint-allow-raw-color: colors from remote API config
    bg: config.iconBgColor || local.bg,
    color: config.iconColor || local.color,
    icon: resolveIcon(config.iconName, local.icon),
  };
}
