import type { MemoryProvider, MemoryStats, QueryResult } from '@zerone-agent/open-agent-sdk';

export interface DreamingConfig {
  agentId: string;
  agentName: string;
  systemPrompt: string;
  memoryProvider: MemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string) => Promise<QueryResult | null>;
  getRecentMessages: (agentId: string, limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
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
}

export interface DreamSchedulerConfig {
  schedule: string;
  memoryProvider: MemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string) => Promise<QueryResult | null>;
  getRecentMessages: (agentId: string, limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  getAgentConfigs: () => Promise<Array<{ id: string; name: string; systemPrompt: string; enabled: boolean }>>;
  onComplete?: (result: DreamingResult) => void;
  onError?: (error: Error, agentId?: string) => void;
}
