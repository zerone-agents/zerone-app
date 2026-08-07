'use client';

import { useAgentInit } from '@/hooks/useAgentInit';
import { AgentInitializationScreen } from './AgentInitializationScreen';

export function AgentInitProvider({ children }: { children: React.ReactNode }) {
  const { state, retry } = useAgentInit();

  if (state.status !== 'done') {
    return <AgentInitializationScreen state={state} onRetry={retry} />;
  }

  return <>{children}</>;
}
