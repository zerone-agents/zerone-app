/**
 * Agent SDK Capabilities Cache — stub implementation for open-agent-sdk.
 *
 * open-agent-sdk does not expose capability query methods (supportedModels,
 * supportedCommands, accountInfo, mcpServerStatus). All functions return
 * empty values. The public API surface is preserved for call-site compatibility.
 */

import type { Agent } from '@zerone-agent/open-agent-sdk';
import type { ModelInfo } from '@zerone-agent/open-agent-sdk';

// ── Stub types (not exported by open-agent-sdk) ──────────────────────────────

export interface SlashCommand {
  name: string;
  description?: string;
}

export interface AccountInfo {
  email?: string;
  name?: string;
}

export interface McpServerStatus {
  name: string;
  status: string;
  toolCount?: number;
}

// ── Cache freshness (always stale — capture is disabled) ─────────────────────

/** Always returns false — capability capture is disabled for open-agent-sdk. */
export function isCacheFresh(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _providerId?: string,
): boolean {
  return false;
}

// ── Capture (no-op) ───────────────────────────────────────────────────────────

/**
 * No-op: open-agent-sdk's Agent does not expose capability query methods.
 */
export async function captureCapabilities(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _sessionId?: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _conversation?: unknown,
): Promise<void> {
  // No-op: open-agent-sdk does not support supportedModels() / supportedCommands() / etc.
}

// ── Cache getters (always empty) ──────────────────────────────────────────────

export function getCachedModels(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _providerId?: string,
): ModelInfo[] {
  return [];
}

export function getCachedCommands(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _providerId?: string,
): SlashCommand[] {
  return [];
}

export function getCachedAccountInfo(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _providerId?: string,
): AccountInfo | null {
  return null;
}

export function getCachedMcpStatus(
  providerId?: string,
): McpServerStatus[] {
  return mcpStatusCache.get(providerId ?? '') ?? [];
}

const mcpStatusCache = new Map<string, McpServerStatus[]>();

export function setCachedMcpStatus(
  providerId?: string,
  servers?: McpServerStatus[],
): void {
  const safeServers = servers ?? [];
  mcpStatusCache.set(providerId ?? '', safeServers);
  for (const server of safeServers) {
    console.log('[mcp-load] cached runtime status', {
      providerId: providerId || '',
      name: server.name,
      status: server.status,
      toolCount: server.toolCount ?? 0,
    });
  }
}

// ── Plugin cache ──────────────────────────────────────────────────────────────

const pluginCache = new Map<string, Array<{ name: string; path: string }>>();

export function getCachedPlugins(
  providerId?: string,
): Array<{ name: string; path: string }> {
  return pluginCache.get(providerId ?? '') ?? [];
}

export function setCachedPlugins(
  providerId?: string,
  plugins?: Array<{ name: string; path: string }>,
): void {
  pluginCache.set(providerId ?? '', plugins ?? []);
}

// ── Cache age ─────────────────────────────────────────────────────────────────

/** Always returns Infinity — cache is never populated. */
export function getCapabilityCacheAge(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _providerId?: string,
): number {
  return Infinity;
}

// ── Refresh (no-op) ────────────────────────────────────────────────────────────

/**
 * No-op: returns empty array.
 * Signature preserved for call-site compatibility.
 */
export async function refreshMcpStatus(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _sessionId?: string,
  providerId?: string,
): Promise<McpServerStatus[]> {
  const servers = getCachedMcpStatus(providerId);
  console.log('[mcp-load] refresh runtime status', {
    sessionId: _sessionId || '',
    providerId: providerId || '',
    serverCount: servers.length,
  });
  return servers;
}

// ── Conversation type re-export (used by conversation-registry callers) ────────

export type { Agent };
