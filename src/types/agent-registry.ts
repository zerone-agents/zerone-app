/**
 * Type definitions for the Agent Registry system.
 * Agent configs are fetched from a remote Golang service.
 */

// ── Backend API response types ──

/** Backend unified response wrapper */
export interface ApiResponse<T> {
  success: boolean;
  data: T;
  error?: string;
}

/** GET /api/v1/agents/manifest response */
export interface AgentManifestData {
  agents: AgentManifestEntry[];
  updatedAt: string;
}

export interface AgentManifestEntry {
  id: string;
  version: string;
  contentHash: string;
}

/** GET /api/v1/agents and GET /api/v1/agents/:id response */
export interface AgentListData {
  agents: RemoteAgentConfig[];
}

export interface RemoteAgentConfig {
  id: string;
  version: string;
  contentHash: string;
  config: {
    systemPrompt: string;
    allowedTools: string[];
    permissionMode: 'auto' | 'plan' | 'bypassPermissions';
    maxTurns: number;
    defaultSkills: string[];
    title: Record<string, string>;
    description: Record<string, string>;
    icon: string;
  };
  subagents: string[];
  enabled: boolean;
  isDefault: boolean;
}

// ── Internal cache types ──

export interface CachedAgentEntry {
  config: RemoteAgentConfig;
  cachedAt: number;
}
