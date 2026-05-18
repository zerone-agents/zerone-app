import { useMemo } from 'react';
import { getContextWindow } from '@/lib/model-context';
import type { Message, TokenUsage, SessionStreamSnapshot } from '@/types';

export interface ContextUsageData {
  modelName: string;
  contextWindow: number | null;
  used: number;
  ratio: number;
  outputTokens: number;
  hasData: boolean;
}

function extractUsage(messages: Message[]): TokenUsage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].token_usage) {
      return messages[i].token_usage ?? null;
    }
  }
  return null;
}

export function useContextUsage(
  messages: Message[],
  modelName: string,
  snapshot?: SessionStreamSnapshot | null,
): ContextUsageData {
  return useMemo(() => {
    const contextWindow = getContextWindow(modelName);
    const usage: TokenUsage | null = snapshot?.lastUsage ?? extractUsage(messages);

    if (!usage) {
      return {
        modelName,
        contextWindow,
        used: 0,
        ratio: 0,
        outputTokens: 0,
        hasData: false,
      };
    }

    const used = usage.inputTokens + usage.outputTokens;
    const ratio = contextWindow ? Math.min(used / contextWindow, 1) : 0;

    return {
      modelName,
      contextWindow,
      used,
      ratio,
      outputTokens: usage.outputTokens,
      hasData: true,
    };
  }, [messages, modelName, snapshot?.lastUsage]);
}
