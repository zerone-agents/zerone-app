'use client';

import { useAgentInit } from '@/hooks/useAgentInit';
import { AgentActivationModal } from './AgentActivationModal';

export function AgentInitProvider({ children }: { children: React.ReactNode }) {
  const { state, retry } = useAgentInit();

  return (
    <>
      {children}
      <AgentActivationModal state={state} onRetry={retry} />
    </>
  );
}
