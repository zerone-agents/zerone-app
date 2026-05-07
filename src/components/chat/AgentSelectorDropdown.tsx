'use client';

import { useRef, useState, useEffect, useCallback, startTransition } from 'react';
import { CaretDown } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { useAgentRegistry } from '@/hooks/useAgentRegistry';
import { remoteConfigToAgentData } from '@/lib/agent-catalog';

interface AgentSelectorDropdownProps {
  selectedAgentId: string | null;
  onAgentSelect: (agentId: string | null) => void;
}

export function AgentSelectorDropdown({ selectedAgentId, onAgentSelect }: AgentSelectorDropdownProps) {
  const { t } = useTranslation();
  const { agents: remoteAgents } = useAgentRegistry();
  const agents = remoteAgents.map(remoteConfigToAgentData);
  const menuRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activatedAgents, setActivatedAgents] = useState<Set<string>>(new Set());

  const fetchAgentStates = useCallback(async () => {
    try {
      const res = await fetch('/api/agents/states');
      if (res.ok) {
        const data = await res.json();
        const states = data.states as Record<string, boolean>;
        const activated = new Set<string>();
        for (const [agentId, isActive] of Object.entries(states)) {
          if (isActive) {
            activated.add(agentId);
          }
        }
        startTransition(() => {
          setActivatedAgents(activated);
        });
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchAgentStates();
  }, [fetchAgentStates]);

  // Close on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  // Close on escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [isOpen]);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId);
  const displayName = selectedAgentId
    ? t(selectedAgent?.titleKey ?? 'chat.yiAssistant')
    : t('chat.yiAssistant');

  const handleSelect = useCallback((agentId: string | null) => {
    onAgentSelect(agentId);
    setIsOpen(false);
  }, [onAgentSelect]);

  const availableAgents = agents.filter((agent) => activatedAgents.has(agent.id));

  return (
    <div ref={menuRef} className="relative inline-flex">
      <Button
        type="button"
        variant="ghost"
        onClick={() => setIsOpen(!isOpen)}
        className={cn(
          'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
          'hover:bg-accent hover:text-accent-foreground',
          isOpen && 'bg-accent text-accent-foreground'
        )}
      >
        {selectedAgentId && selectedAgent ? (
          <span className="shrink-0 w-4 h-4 flex items-center justify-center" style={{ color: selectedAgent.iconColor }}>
            <selectedAgent.icon c="currentColor" />
          </span>
        ) : (
          <span className="text-primary w-4 h-4 flex items-center justify-center">
            {/* Default Yi-One icon */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0">
              <path
                d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="8.5" cy="11" r="1" fill="currentColor" />
              <circle cx="12" cy="11" r="1" fill="currentColor" />
              <circle cx="15.5" cy="11" r="1" fill="currentColor" />
            </svg>
          </span>
        )}
        <span>{displayName}</span>
        <CaretDown
          size={14}
          className={cn(
            'shrink-0 transition-transform duration-200',
            isOpen && 'rotate-180'
          )}
        />
      </Button>

      {isOpen && (
        <div
          className={cn(
            'absolute left-1/2 -translate-x-1/2 bottom-full mb-1',
            'w-48 rounded-md border bg-popover p-1 shadow-md',
            'z-50 max-h-60 overflow-auto'
          )}
        >
          {/* Default Yi-One Assistant */}
          <Button
            type="button"
            variant="ghost"
            onClick={() => handleSelect(null)}
            className={cn(
              'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm',
              'transition-colors text-left justify-start',
              !selectedAgentId
                ? 'bg-accent text-accent-foreground'
                : 'hover:bg-accent/50 text-popover-foreground'
            )}
          >
            <span className="text-primary w-4 h-4 flex items-center justify-center">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0">
                <path
                  d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="8.5" cy="11" r="1" fill="currentColor" />
                <circle cx="12" cy="11" r="1" fill="currentColor" />
                <circle cx="15.5" cy="11" r="1" fill="currentColor" />
              </svg>
            </span>
            <span>{t('chat.yiAssistant')}</span>
          </Button>

          <div className="my-1 h-px bg-border" />

          {/* Agent list */}
          {availableAgents.map((agent) => {
            const AgentIcon = agent.icon;
            const isSelected = selectedAgentId === agent.id;
            return (
              <Button
                key={agent.id}
                type="button"
                variant="ghost"
                onClick={() => handleSelect(agent.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm',
                  'transition-colors text-left justify-start',
                  isSelected
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-accent/50 text-popover-foreground'
                )}
              >
                <span className="shrink-0 w-4 h-4 flex items-center justify-center" style={{ color: agent.iconColor }}>
                  <AgentIcon c="currentColor" />
                </span>
                <span>{t(agent.titleKey)}</span>
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
