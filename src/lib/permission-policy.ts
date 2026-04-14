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
