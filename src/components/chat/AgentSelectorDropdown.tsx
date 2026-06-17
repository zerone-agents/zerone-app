'use client';

import { useRef, useState, useEffect, useCallback } from 'react';
import { CaretDown } from '@/components/ui/icon';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import {
  CommandList,
  CommandListSearch,
  CommandListItems,
  CommandListItem,
  CommandListFooter,
  CommandListFooterAction,
} from '@/components/patterns';
import { getCachedAgents } from '@/lib/remote-agents';
import type { RemoteAgent, LocalizedName } from '@/types';

interface AgentSelectorDropdownProps {
  agents: RemoteAgent[];
  currentAgentId: string | null;
  onAgentChange: (agentId: string | null) => void;
  resolveName: (name: LocalizedName) => string;
}

export function AgentSelectorDropdown({
  agents: initialAgents,
  currentAgentId,
  onAgentChange,
  resolveName,
}: AgentSelectorDropdownProps) {
  const { t } = useTranslation();
  const isZh = t('nav.settings') === '设置';
  const menuRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [agents, setAgents] = useState<RemoteAgent[]>(initialAgents);
  const [activationStates, setActivationStates] = useState<Record<string, boolean>>({});

  const currentAgent = agents.find((a) => a.id === currentAgentId);

  useEffect(() => {
    setAgents(initialAgents);
  }, [initialAgents]);

  useEffect(() => {
    const fetchStates = () => {
      fetch('/api/agents/activation-states')
        .then((res) => res.json())
        .then((data: { states: Record<string, boolean> }) => {
          setActivationStates(data.states);
        })
        .catch(() => {});
    };
    fetchStates();
    window.addEventListener('agent-activation-changed', fetchStates);
    return () => window.removeEventListener('agent-activation-changed', fetchStates);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen]);

  const handleSelect = useCallback((agentId: string | null) => {
    onAgentChange(agentId);
    setIsOpen(false);
    setSearch('');
  }, [onAgentChange]);

  const handleFooterClick = useCallback(() => {
    setIsOpen(false);
    setSearch('');
  }, []);

  const handleToggle = useCallback(() => {
    setIsOpen((prev) => {
      const next = !prev;
      if (next) {
        setAgents(getCachedAgents());
      }
      return next;
    });
  }, []);

  const mq = search.toLowerCase();
  const filteredAgents = agents.filter((a) => {
    if (a.id === 'general') return false;
    if (!activationStates[a.id]) return false;
    if (!mq) return true;
    return resolveName(a.config.title).toLowerCase().includes(mq);
  });

  return (
    <div className="relative" ref={menuRef}>
      <PromptInputButton
        onClick={handleToggle}
      >
        {currentAgent ? (
          <AgentMiniIcon agentId={currentAgent.id} iconName={currentAgent.config.iconName} iconColor={currentAgent.config.iconColor} />
        ) : (
          <DefaultIcon />
        )}
        <span className="text-xs truncate max-w-[80px]">
          {currentAgent ? resolveName(currentAgent.config.title) : t('chat.yiAssistant' as TranslationKey)}
        </span>
        <CaretDown size={10} className={cn("transition-transform duration-200", isOpen && "rotate-180")} />
      </PromptInputButton>

      {isOpen && (
        <CommandList className="w-56 mb-1.5">
          <CommandListSearch
            placeholder={t('agentSelector.search' as TranslationKey)}
            value={search}
            onChange={setSearch}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setIsOpen(false);
                setSearch('');
              }
            }}
          />
          <CommandListItems>
            <CommandListItem
              active={currentAgentId === null}
              onClick={() => handleSelect(null)}
              className="justify-between"
            >
              <span className="text-xs flex items-center gap-1.5">
                <DefaultIcon />
                {t('chat.yiAssistant' as TranslationKey)}
              </span>
              {currentAgentId === null && <span className="text-xs">&#10003;</span>}
            </CommandListItem>

            {filteredAgents.map((agent) => {
              const isActive = currentAgentId === agent.id;
              return (
                <CommandListItem
                  key={agent.id}
                  active={isActive}
                  onClick={() => handleSelect(agent.id)}
                  className="justify-between"
                >
                  <span className="text-xs flex items-center gap-1.5">
                    <AgentMiniIcon agentId={agent.id} iconName={agent.config.iconName} iconColor={agent.config.iconColor} />
                    {resolveName(agent.config.title)}
                    {agent.isDefault && (
                      <span className="text-[9px] px-1 py-0 rounded bg-primary/10 text-primary font-medium">
                        {isZh ? '默认' : 'Default'}
                      </span>
                    )}
                  </span>
                  {isActive && <span className="text-xs">&#10003;</span>}
                </CommandListItem>
              );
            })}

            {filteredAgents.length === 0 && agents.length > 0 && (
              <div className="px-3 py-3 text-center text-xs text-muted-foreground">
                No agents found
              </div>
            )}
          </CommandListItems>
          <CommandListFooter>
            <CommandListFooterAction onClick={handleFooterClick}>
              {t('agentSelector.manageAgents' as TranslationKey)}
            </CommandListFooterAction>
          </CommandListFooter>
        </CommandList>
      )}
    </div>
  );
}

function AgentMiniIcon({ agentId, iconName, iconColor }: { agentId: string; iconName?: string; iconColor?: string }) {
  const branding = getAgentVisualBranding(agentId, { iconName, iconColor });

  return (
    <span className="shrink-0 flex items-center justify-center" style={{ color: branding.color }}>
      <DynamicIcon name={iconName} fallback={branding.icon} size={14} color={branding.color} />
    </span>
  );
}

function DefaultIcon() {
  return (
    <span className="text-primary shrink-0 flex items-center justify-center">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
        <path d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="8.5" cy="11" r="1" fill="currentColor" /><circle cx="12" cy="11" r="1" fill="currentColor" /><circle cx="15.5" cy="11" r="1" fill="currentColor" />
      </svg>
    </span>
  );
}
