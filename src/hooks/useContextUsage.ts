import { useMemo } from 'react';
import { getContextWindow } from '@/lib/model-context';

export interface ContextUsageData {
  modelName: string;
  contextWindow: number | null;
  used: number;
  ratio: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  hasData: boolean;
}

export function useContextUsage(_messages: unknown[], modelName: string): ContextUsageData {
  return useMemo(() => ({
    modelName,
    contextWindow: getContextWindow(modelName),
    used: 0,
    ratio: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    hasData: false,
  }), [modelName]);
}
