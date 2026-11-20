import type { QueryResult, SDKToolResultMessage } from '@zerone-agent/agent-sdk';
import type { MemoryStats } from '../memory/types';
import type { FileMemoryProvider } from '../memory/file-provider';

export { DREAMING_TASK_DEFAULT as DEFAULT_GLOBAL_DREAM_PROMPT } from '../memory/task-defaults';
import type { ResolvedProvider } from '../provider-resolver';
import type { PromotionSource, PromotionOutcome } from '../memory/sqlite-storage';

type DreamRunSettings = { taskPrompt: string; model?: ResolvedProvider };
type DreamAgentOptions = { abortSignal?: AbortSignal; workspace?: string; model?: ResolvedProvider };
export type DreamAgentResult = Pick<QueryResult, 'text' | 'messages' | 'is_error' | 'errors'> & {
  toolResults?: SDKToolResultMessage['result'][];
};

export interface DreamingConfig {
  systemPrompt: string;
  memoryProvider: FileMemoryProvider;
  prepareRun?: () => DreamRunSettings;
  promote?: (source: PromotionSource, content: string) => Promise<PromotionOutcome>;
  resumePromotions?: () => Promise<Array<PromotionOutcome & { workDir: string }>>;
  callAgent: (systemPrompt: string, userPrompt: string, options?: DreamAgentOptions) => Promise<DreamAgentResult | null>;
  getRecentMessages: (limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  auditDir?: string;
}

export interface DreamPromptInput {
  systemPrompt: string;
  memorySnapshot: string;
  userSnapshot: string;
  workspaceSnapshot?: string;
  recentMessages: string;
  stats: {
    memory: MemoryStats;
    user: MemoryStats;
    workspaces?: Array<MemoryStats & { workDir: string }>;
  };
}

export interface ToolCallRecord {
  pass: 'workspace' | 'global';
  workspace?: string;
  outcome: 'succeeded' | 'rejected' | 'missing';
  action: string;
  target: string;
  ok: boolean;
  message: string;
  content?: string;
  /** True if this was a `Memory.add` whose content was promoted from a workspace entry */
  promotedFromWorkspace?: boolean;
}

export interface DreamingResult {
  timestamp: string;
  agentId: 'global';
  status: 'succeeded' | 'failed' | 'timeout' | 'sleep-interrupted';
  durationMs: number;
  summary: {
    totalEntries: number;
    toolCallCount: number;
  };
  analysisText: string;
  toolCalls: ToolCallRecord[];
  promotedCleanups: Array<{ workDir: string; removedCount: number }>;
  error?: string;
}

export interface DreamSchedulerConfig {
  schedule: string;
  systemPrompt: string;
  memoryProvider: FileMemoryProvider;
  prepareRun?: () => DreamRunSettings;
  promote?: DreamingConfig['promote'];
  resumePromotions?: DreamingConfig['resumePromotions'];
  callAgent: (systemPrompt: string, userPrompt: string, options?: DreamAgentOptions) => Promise<DreamAgentResult | null>;
  getRecentMessages: (limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  onComplete?: (result: DreamingResult) => void;
  onError?: (error: Error) => void;
  memoriesDir?: string;
  legacyLastRunFile?: string;
  auditDir?: string;
}
