import path from 'path';
import os from 'os';
import type { CanUseToolResult } from '@codeany/open-agent-sdk';

export const TOOL_RISK_LEVELS = {
  high: ['Write', 'Edit', 'Bash', 'Agent', 'CronCreate', 'RemoteTrigger'],
  medium: [
    'EnterWorktree', 'ExitWorktree',
    'TeamCreate', 'TeamDelete',
    'NotebookEdit', 'Config', 'SendMessage',
  ],
  low: [
    'Read', 'Glob', 'Grep', 'LSP', 'Skill', 'TodoWrite',
    'WebFetch', 'WebSearch', 'ListMcpResource', 'ReadMcpResource',
    'ToolSearch', 'TaskCreate', 'TaskList', 'TaskUpdate', 'TaskGet',
    'TaskStop', 'TaskOutput', 'AskUserQuestion', 'CronList', 'CronDelete',
  ],
} as const;

export type RiskLevel = 'high' | 'medium' | 'low';

export function getRiskLevel(toolName: string): RiskLevel {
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
    // Simple heuristic: matches paths starting with ~/, ./, or /. May produce false positives
    // (e.g., paths in quoted strings like `echo "save to ~/backup"`). Acceptable tradeoff for now.
    const match = cmd.match(/(?:~\/|\.\/|\/)[\w\/.\-]+/);
    return match ? match[0] : null;
  }
  
  return null;
}

export function isPathInWorkspace(pathStr: string, workingDir: string): boolean {
  if (!pathStr || !workingDir) return false;
  
  let normalizedPath = pathStr;
  if (pathStr.startsWith('~')) {
    normalizedPath = pathStr.replace('~', os.homedir());
  }
  
  const absolutePath = path.isAbsolute(normalizedPath)
    ? normalizedPath
    : path.resolve(workingDir, normalizedPath);
  
  const absoluteWorkingDir = path.resolve(workingDir);
  
  return absolutePath.startsWith(absoluteWorkingDir + path.sep) || absolutePath === absoluteWorkingDir;
}

const GLOBAL_KEY_PREFIX = '__yione_session_approved__';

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
