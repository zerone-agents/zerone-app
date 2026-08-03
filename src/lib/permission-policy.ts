import path from 'path';
import os from 'os';
import type { CanUseToolResult } from '@zerone-agent/agent-sdk';
import { registerPendingPermission } from './permission-registry';
import { createPermissionRequest } from './db';
import type { PermissionRequestEvent } from '@/types';

export const TOOL_RISK_LEVELS = {
  high: ['Bash', 'Write', 'Task', 'MultiTask', 'CronCreate', 'CronDelete', 'RemoteTrigger'],
  medium: [
    'TeamCreate', 'TeamDelete',
    'Edit', 'NotebookEdit', 'Config', 'SendMessage',
    'Memory',
  ],
  low: [
    'Read', 'Glob', 'Grep', 'LSP', 'Skill', 'TodoWrite',
    'WebFetch', 'WebSearch', 'ListMcpResource', 'ReadMcpResource',
    'ToolSearch', 'TaskCreate', 'TaskList', 'TaskUpdate', 'TaskGet',
    'TaskStop', 'TaskOutput', 'AskUserQuestion', 'CronList',
  ],
} as const;

export type RiskLevel = 'high' | 'medium' | 'low';

const BASH_COMMAND_RISK_MAP: Record<RiskLevel, string[]> = {
  high: [],
  medium: ['git', 'gh', 'zhub', 'go', 'gofmt', 'python', 'python3', 'node', 'bun', 'npm', 'npx'],
  low: ['ls', 'll', 'pwd', 'cwd', 'which', 'where', 'whoami', 'date', 'df', 'du', 'env', 'printenv', 'file', 'find'],
};

export function getRiskLevel(toolName: string, input?: unknown): RiskLevel {
  if (toolName === 'Bash' && input) {
    const inp = input as Record<string, unknown>;
    if (inp.command && typeof inp.command === 'string') {
      const firstToken = inp.command.trim().split(/\s+/)[0];
      const baseName = path.basename(firstToken);
      if (BASH_COMMAND_RISK_MAP.high.includes(baseName)) return 'high';
      if (BASH_COMMAND_RISK_MAP.medium.includes(baseName)) return 'medium';
      if (BASH_COMMAND_RISK_MAP.low.includes(baseName)) return 'low';
    }
  }

  if (TOOL_RISK_LEVELS.high.includes(toolName as typeof TOOL_RISK_LEVELS.high[number])) return 'high';
  if (TOOL_RISK_LEVELS.medium.includes(toolName as typeof TOOL_RISK_LEVELS.medium[number])) return 'medium';
  return 'low';
}

export function extractPathFromInput(toolName: string, input: unknown): string | null {
  const inp = input as Record<string, unknown>;

  if (inp.file_path && typeof inp.file_path === 'string') return inp.file_path;
  if (inp.path && typeof inp.path === 'string') return inp.path;

  if (toolName === 'NotebookEdit' && inp.notebook_path && typeof inp.notebook_path === 'string') {
    return inp.notebook_path;
  }
  if (toolName === 'LSP' && inp.root_path && typeof inp.root_path === 'string') {
    return inp.root_path;
  }
  if (toolName === 'Bash' && inp.command && typeof inp.command === 'string') {
    const cmd = inp.command;
    // Match standalone path arguments: either at start/after space/after quote,
    // followed by one of: ~/ ./ / .\ C:\ C:/ — then path chars, ending at space/quote/EOL.
    // The .\ and [A-Za-z]:[\\/] prefixes cover PowerShell-style paths.
    const match = cmd.match(/(?:^|[\s'"`])((?:~\/|\.\/|\.\\|\/|[A-Za-z]:[\\\/])[\w\/.\\\-]+)/);
    return match ? match[1] : null;
  }

  return null;
}

export function isPathInWorkspace(pathStr: string, workingDir: string): boolean {
  if (!pathStr || !workingDir) return false;

  let normalizedPath = pathStr;
  if (pathStr.startsWith('~')) {
    normalizedPath = pathStr.replace('~', os.homedir());
  }

  // Always resolve so Unix-style absolute paths (e.g. /home/...) are normalized
  // to the current platform format before comparison.
  const absolutePath = path.resolve(workingDir, normalizedPath);

  const openagentDir = path.join(os.homedir(), '.openagent');
  if (absolutePath.startsWith(openagentDir + path.sep) || absolutePath === openagentDir) {
    return true;
  }

  const zeroneDir = path.join(os.homedir(), '.zerone');
  if (absolutePath.startsWith(zeroneDir + path.sep) || absolutePath === zeroneDir) {
    return true;
  }

  const absoluteWorkingDir = path.resolve(workingDir);

  return absolutePath.startsWith(absoluteWorkingDir + path.sep) || absolutePath === absoluteWorkingDir;
}

const GLOBAL_KEY_PREFIX = '__zerone_session_approved__';

class SessionApprovedRegistryImpl {
  private getKey(sessionId: string): string {
    return `${GLOBAL_KEY_PREFIX}${sessionId}`;
  }

  get(sessionId: string): Set<RiskLevel> {
    const key = this.getKey(sessionId);
    const existing = (globalThis as Record<string, unknown>)[key];
    if (!existing || !(existing instanceof Set)) {
      const newSet = new Set<RiskLevel>();
      (globalThis as Record<string, unknown>)[key] = newSet;
      return newSet;
    }
    return existing as Set<RiskLevel>;
  }

  approve(sessionId: string, riskLevel: RiskLevel): void {
    this.get(sessionId).add(riskLevel);
  }

  isApproved(sessionId: string, riskLevel: RiskLevel): boolean {
    return this.get(sessionId).has(riskLevel);
  }

  clear(sessionId: string): void {
    const key = this.getKey(sessionId);
    (globalThis as Record<string, unknown>)[key] = undefined;
  }
}

export const SessionApprovedRegistry = new SessionApprovedRegistryImpl();

interface CanUseToolHandlerOptions {
  sessionId: string;
  workingDir: string;
  emitPermissionRequest: (event: PermissionRequestEvent) => void;
  abortSignal?: AbortSignal;
  onWaitingPermission?: () => void;
  onPermissionResolved?: (permissionRequestId: string) => void;
  notifyPermissionRequest?: (toolName: string, input: Record<string, unknown>) => void;
  /** When true, auto-approve all tool calls without creating permission requests */
  bypassPermissions?: boolean;
  /** Dynamic getter — re-reads profile from DB on each tool call so mid-stream changes take effect immediately */
  getPermissionProfile?: () => 'default' | 'relaxed' | 'full_access';
}

export function createCanUseToolHandler(
  options: CanUseToolHandlerOptions,
): (tool: { name: string }, input: unknown) => Promise<CanUseToolResult> {
  return async (tool, input) => {
    const toolName = tool.name;
    const riskLevel = getRiskLevel(toolName, input);
    const profile = options.getPermissionProfile?.() ?? 'default';

    if (options.bypassPermissions || profile === 'full_access') {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

    if (riskLevel === 'low' || (riskLevel === 'medium' && profile === 'relaxed')) {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

    const pathStr = extractPathFromInput(toolName, input);
    const pathOutsideWorkspace = pathStr && !isPathInWorkspace(pathStr, options.workingDir);

    if (!pathOutsideWorkspace && SessionApprovedRegistry.isApproved(options.sessionId, riskLevel)) {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

    const permissionRequestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const permEvent: PermissionRequestEvent = {
      permissionRequestId,
      toolName,
      toolInput: input as Record<string, unknown>,
      riskLevel,
      pathOutside: pathOutsideWorkspace
        ? { path: pathStr!, workspace: options.workingDir }
        : undefined,
      suggestions: undefined,
      decisionReason: undefined,
      blockedPath: undefined,
      toolUseId: '',
      description: (input as Record<string, unknown>).description as string | undefined,
    };

    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString().replace('T', ' ').split('.')[0];
    try {
      createPermissionRequest({
        id: permissionRequestId,
        sessionId: options.sessionId,
        sdkSessionId: '',
        toolName,
        toolInput: JSON.stringify(input),
        decisionReason: '',
        expiresAt,
      });
    } catch (e) {
      console.warn('[permission-policy] Failed to persist permission request:', e);
    }

    options.emitPermissionRequest(permEvent);

    options.onWaitingPermission?.();
    options.notifyPermissionRequest?.(toolName, input as Record<string, unknown>);

    const result = await registerPendingPermission(
      permissionRequestId,
      options.sessionId,
      input as Record<string, unknown>,
      options.abortSignal,
    );

    options.onPermissionResolved?.(permissionRequestId);

    if (result.behavior === 'allow_session') {
      SessionApprovedRegistry.approve(options.sessionId, riskLevel);
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

    if (result.behavior === 'allow') {
      return { behavior: 'allow', updatedInput: result.updatedInput };
    }

    return { behavior: 'deny', message: result.message };
  };
}
