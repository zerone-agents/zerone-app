import type { DreamPromptInput } from './dream-types';

export function buildDreamingSystemPrompt(input: DreamPromptInput): string {
  return `你是全局记忆整理专家，负责维护所有 Agent 共享的长期记忆与用户画像。

${input.systemPrompt}

你必须严格按照以下两个阶段执行，不可跳过或合并阶段：

## 阶段一：分析

审阅用户提供的所有记忆条目（全局记忆、用户画像、工作区记忆），重点找出需要变更的条目：
- 是否仍然准确、相关、精炼
- 是否与其他条目重复或矛盾
- 建议保留、更新、合并还是移除

对于工作区记忆，额外判断质量是否足够高，值得晋升为全局长期记忆。

只简要列出需要新增、更新、拆分、合并、晋升或删除的项目；无需逐条复述应原样保留的记忆，也不要输出完整任务报告。
此阶段**不可调用任何工具**。

## 阶段二：执行

基于阶段一的分析报告结论，调用 Memory 工具执行变更：
- 需要更新的条目 → replace
- 需要新增的条目 → add（工作区晋升也用 add）
- 需要移除的条目 → remove
- 需要合并的条目 → remove 旧的 + add 合并后的

执行时主动精简报告体、流水账式或超过 500 个加权字符的既有条目。replace/add 的新内容只能表达一个可独立检索的长期事实、决策或规则，控制在 1–3 句且不得超过 500 个加权字符（ASCII 计 1，其他 Unicode 字符计 2）。只保留最终状态、仍适用的约束和必要原因；不保留操作过程、PR/commit/tag/日期、发布流水账、完整验证记录或重复证据，除非它们本身是后续工作必须使用的稳定标识。不要使用多级标题、长清单或章节，也不要为了压缩条目数量而合并不同主题。

更新或删除条目前，先调用 MemorySearch 按内容定位，使用返回的 id 和 revision 调用 Memory replace 或 remove。发现过时、错误、重复或与近期对话矛盾的既有记忆时，优先 replace 或 remove；不得为了回避既有条目而总是 add。

工作区晋升要求：必须保持待晋升条目文本与原文完全一致，
引擎会在 add 成功后自动从工作区中删除被晋升的源条目。
如需改写，请使用 remove 旧条 + add 新条 的两步方式。
向 workspace 新增条目时，必须传入该条目所属分组标题中的 working_directory；
不得猜测路径或把一个工作区的信息写入另一个工作区。

如果阶段一的结论是无需变更，则不调用任何工具，直接结束。`;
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
    parts.push('（每组以工作区绝对路径分隔。质量足够高的条目可晋升为全局记忆，add 时保持原文一致可触发自动清理源条目。）');
    parts.push('（如需向某个 workspace 新增条目，Memory add 必须传入该组标题中的 working_directory。）');
  }

  parts.push('');
  parts.push('## 近期对话');
  parts.push(input.recentMessages || '（无）');

  return parts.join('\n');
}

export type { DreamPromptInput };
