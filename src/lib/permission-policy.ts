import { needsConfirmation } from './ask-when-needed';
import path from 'path';
import os from 'os';
import { type CanUseToolResult } from '@zerone-agent/agent-sdk';
import { registerPendingPermission } from './permission-registry';
import { createPermissionRequest } from './db';
import type { PermissionRequestEvent, PermissionProfile } from '@/types';

export const TOOL_RISK_LEVELS = {
  high: ['Bash', 'Write', 'Task', 'MultiTask', 'CronCreate', 'CronDelete'],
  medium: ['Edit', 'Config'],
  low: [
    'Read', 'Glob', 'Grep', 'Skill', 'TodoWrite',
    'WebFetch', 'WebSearch', 'FindTool', 'AskUserQuestion', 'CronList',
  ],
} as const;

export const APP_TOOL_RISK_LEVELS = {
  medium: ['Memory'],
  low: ['MemorySearch', 'SessionSearch'],
} as const;

export type RiskLevel = 'high' | 'medium' | 'low';

const BASH_COMMAND_RISK_MAP: Record<RiskLevel, string[]> = {
  high: [],
  medium: ['git', 'gh', 'officecli', 'zhub', 'go', 'gofmt', 'python', 'python3', 'node', 'bun', 'npm', 'npx'],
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
  if (TOOL_RISK_LEVELS.low.includes(toolName as typeof TOOL_RISK_LEVELS.low[number])) return 'low';
  if (APP_TOOL_RISK_LEVELS.medium.includes(toolName as typeof APP_TOOL_RISK_LEVELS.medium[number])) return 'medium';
  if (APP_TOOL_RISK_LEVELS.low.includes(toolName as typeof APP_TOOL_RISK_LEVELS.low[number])) return 'low';
  return 'high';
}

export function extractPathFromInput(toolName: string, input: unknown): string | null {
  const inp = input as Record<string, unknown>;

  if (inp.file_path && typeof inp.file_path === 'string') return inp.file_path;
  if (inp.path && typeof inp.path === 'string') return inp.path;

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

  const absoluteWorkingDir = path.resolve(workingDir);

  return absolutePath.startsWith(absoluteWorkingDir + path.sep) || absolutePath === absoluteWorkingDir;
}

function evaluateTool(
  profile: PermissionProfile,
  toolName: string,
  input: Record<string, unknown>,
  workingDir: string,
) {
  if (profile === 'full_access' || (profile === 'relaxed' && !needsConfirmation(toolName, input, workingDir))) {
    return { autoApprove: true } as const;
  }
  const target = extractPathFromInput(toolName, input);
  const outsidePath = target && !isPathInWorkspace(target, workingDir) ? target : null;
  const riskLevel: RiskLevel = profile === 'relaxed' ? 'high' : getRiskLevel(toolName, input);
  if (!outsidePath && riskLevel !== 'high') return { autoApprove: true } as const;
  return { autoApprove: false, riskLevel, outsidePath } as const;
}

export function shouldAutoApproveTool(...args: Parameters<typeof evaluateTool>): boolean {
  return evaluateTool(...args).autoApprove;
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
  getPermissionProfile?: () => PermissionProfile;
}

export function createCanUseToolHandler(
  options: CanUseToolHandlerOptions,
): (tool: { name: string }, input: unknown) => Promise<CanUseToolResult> {
  return async (tool, input) => {
    const toolName = tool.name;
    const inp = (input ?? {}) as Record<string, unknown>;
    const profile = options.getPermissionProfile?.() ?? 'default';

    if (options.bypassPermissions) return { behavior: 'allow', updatedInput: inp };
    const decision = evaluateTool(profile, toolName, inp, options.workingDir);
    if (decision.autoApprove) return { behavior: 'allow', updatedInput: inp };

    const { riskLevel, outsidePath } = decision;
    const allowSession = profile === 'default' && !outsidePath;
    if (allowSession && SessionApprovedRegistry.isApproved(options.sessionId, riskLevel)) {
      return { behavior: 'allow', updatedInput: inp };
    }

    const permissionRequestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const permEvent: PermissionRequestEvent = {
      permissionRequestId,
      toolName,
      toolInput: inp,
      riskLevel,
      pathOutside: outsidePath
        ? { path: outsidePath, workspace: options.workingDir }
        : undefined,
      suggestions: undefined,
      decisionReason: undefined,
      blockedPath: undefined,
      toolUseId: '',
      description: inp.description as string | undefined,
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

    const pending = registerPendingPermission(
      permissionRequestId,
      options.sessionId,
      inp,
      options.abortSignal,
      allowSession,
    );

    options.emitPermissionRequest(permEvent);

    options.onWaitingPermission?.();
    options.notifyPermissionRequest?.(toolName, inp);

    const result = await pending;
    options.onPermissionResolved?.(permissionRequestId);

    if (result.behavior === 'allow_session') {
      if (allowSession) SessionApprovedRegistry.approve(options.sessionId, riskLevel);
      return { behavior: 'allow', updatedInput: inp };
    }

    if (result.behavior === 'allow') {
      return { behavior: 'allow', updatedInput: result.updatedInput };
    }

    return { behavior: 'deny', message: result.message };
  };
}
