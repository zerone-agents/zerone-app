import type { QueryResult } from '@zerone-agent/open-agent-sdk';
import type { MemoryStats } from '../memory/types';
import type { FileMemoryProvider } from '../memory/file-provider';

export const DEFAULT_GLOBAL_DREAM_PROMPT = `你是一个跨 Agent 共享的全局记忆整理助手。`;

export interface DreamingConfig {
  /** @deprecated kept for backward compatibility; dreaming no longer iterates per-agent */
  agentId: string;
  /** @deprecated kept for backward compatibility */
  agentName: string;
  /** @deprecated kept for backward compatibility; the global prompt is used by default */
  systemPrompt: string;
  memoryProvider: FileMemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string) => Promise<QueryResult | null>;
  getRecentMessages: (agentId: string, limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  workspaceProvider?: import('../memory/workspace-provider').WorkspaceMemoryProvider;
}

export interface DreamPromptInput {
  agentName: string;
  systemPrompt: string;
  memorySnapshot: string;
  userSnapshot: string;
  workspaceSnapshot?: string;
  recentMessages: string;
  stats: { memory: MemoryStats; user: MemoryStats; workspace?: MemoryStats };
}

export interface ToolCallRecord {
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
  agentId: string;
  durationMs: number;
  summary: {
    totalEntries: number;
    toolCallCount: number;
  };
  analysisText: string;
  toolCalls: ToolCallRecord[];
  promotedCleanups: Array<{ workDir: string; removedCount: number }>;
}

export interface DreamSchedulerConfig {
  schedule: string;
  memoryProvider: FileMemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string) => Promise<QueryResult | null>;
  getRecentMessages: (agentId: string, limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  /** @deprecated no longer used; dreaming is a single-instance global run */
  getAgentConfigs: () => Promise<Array<{ id: string; name: string; systemPrompt: string; enabled: boolean }>>;
  workspaceProvider?: import('../memory/workspace-provider').WorkspaceMemoryProvider;
  onComplete?: (result: DreamingResult) => void;
  onError?: (error: Error, agentId?: string) => void;
  memoriesDir?: string;
}
