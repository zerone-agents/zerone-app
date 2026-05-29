import type { DreamPromptInput } from './dream-types';

export function buildDreamingPrompt(input: DreamPromptInput): string {
  return `你是 ${input.agentName} 的记忆整理专家。

【你的身份与职责】
${input.systemPrompt}

【当前记忆状态】
工作记忆（MEMORY）：${input.stats.memory.percentage}% 已用（${input.stats.memory.used}/${input.stats.memory.limit} 字符）
用户画像（USER）：${input.stats.user.percentage}% 已用（${input.stats.user.used}/${input.stats.user.limit} 字符）
${input.stats.workspace ? `工作区记忆（WORKSPACE）：${input.stats.workspace.percentage}% 已用（${input.stats.workspace.used}/${input.stats.workspace.limit} 字符）` : ''}

【当前工作记忆（MEMORY）内容】
${input.memorySnapshot || '（无）'}

【当前用户画像（USER）内容】
${input.userSnapshot || '（无）'}

${input.workspaceSnapshot ? `【工作区记忆（来自 workspace_memory.jsonl）】
${input.workspaceSnapshot}

注意：这些是临时存储在工作区中的记忆。如果某条工作区记忆质量足够高（composite ≥ 7 且 suggestion 不为 remove），它将被晋升为全局长期记忆（MEMORY）。
` : ''}【近期对话记录】
${input.recentMessages || '（无）'}

请基于你的身份和职责，逐条评估以上记忆：

1. relevance（1-10）：这条记忆与你的职责有多相关？不相关 = 1，高度相关 = 10
2. accuracy（1-10）：信息是否仍然准确有效？
3. uniqueness（1-10）：是否与其他记忆重复或矛盾？完全重复 = 1，完全独特 = 10
4. conciseness（1-10）：表达是否精炼？冗余 = 1，简洁 = 10

注意：
- 你是 ${input.agentName}，只评估与**你的职责**相关的记忆
- 不相关的记忆即使"准确"也应建议移除
- 如果多条记忆表达同一事实，建议合并

返回严格的 JSON 格式（不要 markdown 代码块）：
{
  "analysis": [
    {
      "original": "原始记忆文本",
      "scores": { "relevance": 8, "accuracy": 9, "uniqueness": 7, "conciseness": 6 },
      "composite": 7.5,
      "suggestion": "keep",
      "reason": "与你的职责高度相关..."
    }
  ],
  "operations": [
    { "action": "replace", "target": "memory", "oldText": "旧文本", "newText": "新文本", "score": 8.5 }
  ]
}`;
}
