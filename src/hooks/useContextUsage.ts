import { useMemo } from 'react';
import type { Message, TokenUsage, SessionStreamSnapshot } from '@/types';

const DEFAULT_CONTEXT_WINDOW = 200_000;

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
    const msg = messages[i];
    if (msg.role === 'assistant' && msg.token_usage) {
      return msg.token_usage ?? null;
    }
    // Compact boundary: a manual compact message (no token_usage, compact-only content)
    // signals that all prior token stats are irrelevant — context was compressed.
    if (msg.role === 'assistant' && !msg.token_usage && msg.content.startsWith('[{"type":"compact"')) {
      return null;
    }
  }
  return null;
}

export function useContextUsage(
  messages: Message[],
  modelName: string,
  snapshot?: SessionStreamSnapshot | null,
  contextWindow?: number,
): ContextUsageData {
  return useMemo(() => {
    const effectiveContextWindow = contextWindow ?? DEFAULT_CONTEXT_WINDOW;
    const usage: TokenUsage | null = snapshot?.lastUsage ?? extractUsage(messages);

    if (!usage) {
      return {
        modelName,
        contextWindow: effectiveContextWindow,
        used: 0,
        ratio: 0,
        outputTokens: 0,
        hasData: false,
      };
    }

    const used = (usage.totalInputTokens ?? usage.inputTokens) + usage.outputTokens;
    const ratio = effectiveContextWindow ? Math.min(used / effectiveContextWindow, 1) : 0;

    return {
      modelName,
      contextWindow: effectiveContextWindow,
      used,
      ratio,
      outputTokens: usage.outputTokens,
      hasData: true,
    };
  }, [messages, modelName, snapshot?.lastUsage, contextWindow]);
}
