/**
 * Agent SDK Capabilities Cache — stub implementation for open-agent-sdk.
 *
 * open-agent-sdk does not expose capability query methods (supportedModels,
 * supportedCommands, accountInfo, mcpServerStatus). All functions return
 * empty values. The public API surface is preserved for call-site compatibility.
 */

import type { Agent } from '@codeany/open-agent-sdk';
import type { ModelInfo } from '@codeany/open-agent-sdk';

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
}

// ── Cache freshness (always stale — capture is disabled) ─────────────────────

/** Always returns false — capability capture is disabled for open-agent-sdk. */
export function isCacheFresh(_providerId: string = ''): boolean {
  return false;
}

// ── Capture (no-op) ───────────────────────────────────────────────────────────

/**
 * No-op: open-agent-sdk's Agent does not expose capability query methods.
 */
export async function captureCapabilities(
  _sessionId: string,
  _conversation: unknown,
  _providerId: string = '',
): Promise<void> {
  // No-op: open-agent-sdk does not support supportedModels() / supportedCommands() / etc.
}

// ── Cache getters (always empty) ──────────────────────────────────────────────

export function getCachedModels(_providerId: string = ''): ModelInfo[] {
  return [];
}

export function getCachedCommands(_providerId: string = ''): SlashCommand[] {
  return [];
}

export function getCachedAccountInfo(_providerId: string = ''): AccountInfo | null {
  return null;
}

export function getCachedMcpStatus(_providerId: string = ''): McpServerStatus[] {
  return [];
}

// ── Plugin cache ──────────────────────────────────────────────────────────────

const pluginCache = new Map<string, Array<{ name: string; path: string }>>();

export function getCachedPlugins(providerId: string = ''): Array<{ name: string; path: string }> {
  return pluginCache.get(providerId) ?? [];
}

export function setCachedPlugins(providerId: string, plugins: Array<{ name: string; path: string }>): void {
  pluginCache.set(providerId, plugins);
}

// ── Cache age ─────────────────────────────────────────────────────────────────

/** Always returns Infinity — cache is never populated. */
export function getCapabilityCacheAge(_providerId: string = ''): number {
  return Infinity;
}

// ── Refresh (no-op) ────────────────────────────────────────────────────────────

/**
 * No-op: returns empty array.
 * Signature preserved for call-site compatibility.
 */
export async function refreshMcpStatus(
  _sessionId: string,
  _providerId: string = '',
): Promise<McpServerStatus[]> {
  return [];
}

// ── Conversation type re-export (used by conversation-registry callers) ────────

export type { Agent };
