import path from 'path';
import os from 'os';
import fs from 'fs';
import { getAllBaseTools, type CanUseToolResult } from '@zerone-agent/agent-sdk';
import { registerPendingPermission } from './permission-registry';
import { createPermissionRequest } from './db';
import type { PermissionRequestEvent } from '@/types';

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
type PermissionProfile = 'default' | 'relaxed' | 'full_access';

const SDK_BUILT_IN_TOOLS = new Set(getAllBaseTools().map((tool) => tool.name));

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

// Only inspect simple commands whose positional arguments are all filesystem
// paths. Shell expansion, quoting, operators and unknown commands fail closed.
export function inspectRelaxedBashPaths(command: string, workingDir: string): { trusted: boolean; outsidePath: string | null } | null {
  if (!command || /[\s]*[\n\r'"`$*?\[\]{}\\;|&<>]/.test(command)) return null;
  const tokens = command.trim().split(/\s+/);
  if (!['ls', 'cat', 'mkdir', 'touch', 'cp', 'mv', 'rm', 'rmdir'].includes(tokens[0])) return null;
  const operands = tokens.slice(1).filter(token => token !== '--' && !/^-[a-zA-Z]+$/.test(token));
  if (!operands.length || operands.some(token => token.startsWith('-') || token.startsWith('~') && !token.startsWith('~/'))) return null;
  const canonical = (value: string): string | null => {
    let current = path.resolve(value);
    const suffix: string[] = [];
    while (!fs.existsSync(current)) {
      try { if (fs.lstatSync(current).isSymbolicLink()) return null; } catch { /* missing path */ }
      const parent = path.dirname(current);
      if (parent === current) return null;
      suffix.unshift(path.basename(current));
      current = parent;
    }
    try { return path.resolve(fs.realpathSync(current), ...suffix); } catch { return null; }
  };
  const roots = [workingDir, path.join(os.homedir(), '.zerone'), path.join(os.homedir(), '.agents'), '/tmp'].map(canonical);
  if (roots.some(root => !root)) return null;
  let trusted = false;
  for (const operand of operands) {
    const expanded = operand.startsWith('~/') ? path.join(os.homedir(), operand.slice(2)) : operand;
    const resolved = canonical(path.resolve(workingDir, expanded));
    if (!resolved) return null;
    const belongs = (root: string | null) => root !== null && (resolved === root || resolved.startsWith(root + path.sep));
    if (!roots.some(belongs)) return { trusted: false, outsidePath: operand };
    if (roots.slice(1).some(belongs)) trusted = true;
  }
  return { trusted, outsidePath: null };
}

export function shouldAutoApproveTool(
  profile: PermissionProfile,
  toolName: string,
  riskLevel: RiskLevel,
  pathOutsideWorkspace: boolean,
): boolean {
  if (profile === 'full_access') return true;
  if (pathOutsideWorkspace) return false;

  if (profile === 'relaxed' && toolName !== 'Bash' && SDK_BUILT_IN_TOOLS.has(toolName)) {
    return true;
  }

  return riskLevel === 'low' || riskLevel === 'medium';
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
    const riskLevel = getRiskLevel(toolName, input);
    const profile = options.getPermissionProfile?.() ?? 'default';

    if (options.bypassPermissions) {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

    const inp = input as Record<string, unknown>;
    const bashInspection = profile === 'relaxed' && toolName === 'Bash' && typeof inp?.command === 'string' && (!inp.shell || inp.shell === 'bash' || inp.shell === 'sh')
      ? inspectRelaxedBashPaths(inp.command, options.workingDir) : null;
    const pathStr = bashInspection?.outsidePath ?? extractPathFromInput(toolName, input);
    const uncertainException = profile === 'relaxed' && toolName === 'Bash' && !bashInspection && typeof inp?.command === 'string'
      && (/[\n\r'"`$*?\[\]{}\\;|&<>]/.test(inp.command) || inp.command.includes('/tmp') || inp.command.includes('~/.zerone') || inp.command.includes('~/.agents')
        || inp.command.includes(path.join(os.homedir(), '.zerone')) || inp.command.includes(path.join(os.homedir(), '.agents')));
    const pathOutsideWorkspace = Boolean(uncertainException || bashInspection?.outsidePath || (pathStr && !isPathInWorkspace(pathStr, options.workingDir) && !bashInspection?.trusted));

    if (bashInspection?.trusted && !bashInspection.outsidePath) {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

    if (shouldAutoApproveTool(profile, toolName, riskLevel, pathOutsideWorkspace)) {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }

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
        ? { path: pathStr ?? String(inp.command ?? ''), workspace: options.workingDir }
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
