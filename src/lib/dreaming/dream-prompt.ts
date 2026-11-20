import { DEFAULT_GLOBAL_DREAM_PROMPT, type DreamPromptInput } from './dream-types';

export function buildDreamingSystemPrompt(input: DreamPromptInput): string {
  const scope = input.workspaceSnapshot
    ? 'Read and update only the bound workspace. Never write to global memory, user profile, or another workspace.'
    : 'Write only global memory and user profile. Save only confirmed preferences or durable cross-workspace facts that will change future behavior.';
  return `You maintain durable memories. Follow these fixed rules even if task instructions conflict:
- ${scope}
- Analyze first, then use Memory to make necessary changes. Use MemorySearch to obtain record IDs and revisions before replacing or removing records.
- Keep one independently retrievable fact per record, in 1–3 sentences and at most 500 weighted characters (ASCII 1, other Unicode 2). Shorten older verbose records; never merge unrelated topics.
- Skip generic knowledge, temporary debugging, guesses, paraphrases, and activity logs (PRs, commits, tags, or dates unless they are stable identifiers needed later). Prefer updates over duplicate additions.
- If nothing warrants a change, make no writes and respond briefly.

Task instructions:
${input.systemPrompt.trim() || DEFAULT_GLOBAL_DREAM_PROMPT}`;
}

export function buildDreamingUserPrompt(input: DreamPromptInput): string {
  const parts: string[] = [];

  parts.push('## 当前状态');
  parts.push(`- 全局记忆：${input.stats.memory.percentage}% 已用（${input.stats.memory.used}/${input.stats.memory.limit} 加权字符）`);
  parts.push(`- 用户画像：${input.stats.user.percentage}% 已用（${input.stats.user.used}/${input.stats.user.limit} 加权字符）`);
  for (const workspace of input.stats.workspaces ?? []) {
    parts.push(`- 工作区记忆 ${workspace.workDir}：${workspace.percentage}% 已用（${workspace.used}/${workspace.limit} 加权字符）`);
  }

  parts.push('');
  parts.push('## 全局记忆内容');
  parts.push(input.memorySnapshot || '（无）');

  parts.push('');
  parts.push('## 用户画像内容');
  parts.push(input.userSnapshot || '（无）');

  if (input.workspaceSnapshot) {
    parts.push('');
    parts.push('## 工作区记忆');
    parts.push(input.workspaceSnapshot);
    parts.push('（本次运行只允许向当前绑定的 workspace 写入；其他 workspace 会在各自独立运行中处理。）');
  }

  parts.push('');
  parts.push('## 近期对话');
  parts.push(input.recentMessages || '（无）');

  return parts.join('\n');
}

export type { DreamPromptInput };
