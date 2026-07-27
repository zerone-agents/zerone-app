export type MemoryTarget = 'memory' | 'user' | 'workspace';

export interface MemoryEntry {
  id: string;
  target: MemoryTarget;
  agentName: string;
  content: string;
  importance?: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryStats {
  used: number;
  limit: number;
  percentage: number;
}

export interface MemorySearchResult {
  messageId: string;
  content: string;
  sessionId: string;
  role: string;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  title: string;
  model?: string;
  createdAt: string;
  messageCount: number;
}

export interface MessageInfo {
  id: string;
  role: string;
  content: string;
  createdAt: string;
}
