import type { TokenUsage } from '@/types';

export interface RawSdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_input_tokens?: number;
  totalInputTokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** SDK totals already include cache exactly once, regardless of provider. */
export function toTokenUsage(raw: RawSdkUsage): TokenUsage {
  const totalInput = raw.total_input_tokens ?? raw.totalInputTokens
    // Legacy Anthropic-shaped usage without a normalized total.
    ?? ((raw.input_tokens ?? 0)
      + (raw.cache_read_input_tokens ?? 0)
      + (raw.cache_creation_input_tokens ?? 0));
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    totalInputTokens: totalInput,
    cacheReadTokens: raw.cache_read_input_tokens ?? 0,
    cacheCreationTokens: raw.cache_creation_input_tokens ?? 0,
  };
}
