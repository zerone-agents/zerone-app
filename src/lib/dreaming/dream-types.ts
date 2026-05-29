import type { MemoryProvider, MemoryStats } from '@zerone-agent/open-agent-sdk';

export interface DreamingConfig {
  agentId: string;
  agentName: string;
  systemPrompt: string;
  memoryProvider: MemoryProvider;
  callModel: (prompt: string) => Promise<string>;
  getRecentMessages: (agentId: string, limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
}

export interface DreamScores {
  relevance: number;
  accuracy: number;
  uniqueness: number;
  conciseness: number;
}

export interface DreamAnalysisItem {
  original: string;
  scores: DreamScores;
  composite: number;
  suggestion: 'keep' | 'merge' | 'remove' | 'rewrite';
  reason: string;
}

export interface DreamOperation {
  action: 'add' | 'replace' | 'remove';
  target: 'memory' | 'user';
  oldText?: string;
  newText?: string;
  content?: string;
  score: number;
}

export interface DreamingResult {
  timestamp: string;
  agentId: string;
  durationMs: number;
  summary: {
    totalEntries: number;
    operations: number;
    avgScore: number;
    highValueCount: number;
    mediumValueCount: number;
    removedCount: number;
  };
  analysis: DreamAnalysisItem[];
  operations: DreamOperation[];
  executionResults: Array<{ ok: boolean; message: string }>;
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

export interface DreamSchedulerConfig {
  schedule: string;
  memoryProvider: MemoryProvider;
  callModel: (prompt: string) => Promise<string>;
  getRecentMessages: (agentId: string, limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  getAgentConfigs: () => Promise<Array<{ id: string; name: string; systemPrompt: string; enabled: boolean }>>;
  onComplete?: (result: DreamingResult) => void;
  onError?: (error: Error, agentId?: string) => void;
}
