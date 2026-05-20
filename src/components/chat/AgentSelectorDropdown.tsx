'use client';

import { useRef, useState, useEffect, useCallback } from 'react';
import { CaretDown } from '@/components/ui/icon';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';

interface AgentSelectorDropdownProps {
  selectedAgentId: string | null;
  onAgentSelect: (agentId: string | null) => void;
}

export function AgentSelectorDropdown({ selectedAgentId, onAgentSelect }: AgentSelectorDropdownProps) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const { agents, resolveName } = useRemoteAgents();
  const { activationStates } = useAgentActivationStates();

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
  const displayName = selectedAgent
    ? resolveName(selectedAgent.config.title)
    : t('chat.yiAssistant');

  const handleSelect = useCallback((agentId: string | null) => {
    onAgentSelect(agentId);
    setIsOpen(false);
  }, [onAgentSelect]);

  const availableAgents = agents.filter((a) => a.enabled && activationStates[a.id]);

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
          <AgentMiniIcon agentId={selectedAgent.id} iconName={selectedAgent.config.iconName} iconColor={selectedAgent.config.iconColor} />
        ) : (
          <span className="text-primary w-4 h-4 flex items-center justify-center">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0">
              <path d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="8.5" cy="11" r="1" fill="currentColor" /><circle cx="12" cy="11" r="1" fill="currentColor" /><circle cx="15.5" cy="11" r="1" fill="currentColor" />
            </svg>
          </span>
        )}
        <span>{displayName}</span>
        <CaretDown size={14} className={cn('shrink-0 transition-transform duration-200', isOpen && 'rotate-180')} />
      </Button>

      {isOpen && (
        <div className={cn(
          'absolute left-1/2 -translate-x-1/2 bottom-full mb-1',
          'w-48 rounded-md border bg-popover p-1 shadow-md',
          'z-50 max-h-60 overflow-auto'
        )}>
          {/* Default Yi-One Assistant */}
          <Button
            type="button"
            variant="ghost"
            onClick={() => handleSelect(null)}
            className={cn(
              'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm',
              'transition-colors text-left justify-start',
              !selectedAgentId ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50 text-popover-foreground'
            )}
          >
            <span className="text-primary w-4 h-4 flex items-center justify-center">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0">
                <path d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="8.5" cy="11" r="1" fill="currentColor" /><circle cx="12" cy="11" r="1" fill="currentColor" /><circle cx="15.5" cy="11" r="1" fill="currentColor" />
              </svg>
            </span>
            <span>{t('chat.yiAssistant')}</span>
          </Button>

          <div className="my-1 h-px bg-border" />

          {/* Agent list */}
          {availableAgents.map((agent) => {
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
                  isSelected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50 text-popover-foreground'
                )}
              >
                <AgentMiniIcon agentId={agent.id} iconName={agent.config.iconName} iconColor={agent.config.iconColor} />
                <span>{resolveName(agent.config.title)}</span>
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Mini icon for dropdown items ──

function AgentMiniIcon({ agentId, iconName, iconColor }: { agentId: string; iconName?: string; iconColor?: string }) {
  const branding = getAgentVisualBranding(agentId, { iconName, iconColor });

  return (
    <span className="shrink-0 w-4 h-4 flex items-center justify-center" style={{ color: branding.color }}>
      <DynamicIcon name={iconName} fallback={branding.icon} size={16} color={branding.color} />
    </span>
  );
}
