import { defineTool } from '@zerone-agent/open-agent-sdk';
import type { FileMemoryProvider } from './file-provider';
import { MEMORY_LIMIT, USER_LIMIT, WORKSPACE_MEMORY_LIMIT } from './format';

export function createMemoryTool(provider: FileMemoryProvider) {
  return defineTool({
    name: 'Memory',
    description: `管理跨会话的持久记忆。

记忆目标：
  memory    — 全局笔记：项目约定、环境事实、学到的经验教训。所有会话共享。
              上限：${MEMORY_LIMIT} 字符。超过 80% 时请合并条目。
  user      — 用户画像：偏好、沟通风格、期望。
              上限：${USER_LIMIT} 字符。
  workspace — 工作区记忆：仅与当前工作目录相关的局部笔记（如该项目的特定配置、文件结构等）。
              上限：${WORKSPACE_MEMORY_LIMIT} 字符。仅在有工作目录的会话中可用。

操作类型：
  add       — 添加条目。添加前必须检查该目标是否已有含义冲突或过时的条目，如有则改用 replace 而非 add。
              XML 快照中：<global_memory> 标签对应 target:memory，<user_profile> 对应 target:user，<workspace_memory> 对应 target:workspace。
  replace   — 替换条目（当新信息覆盖/更新/推翻已有信息时使用，不要用 add 造成冲突重复）。
               old_text 指定要被替换的旧内容（支持模糊匹配），new_text 指定新内容。
               content 字段在 replace 操作中不生效，请填写 new_text 而非 content。
  remove    — 删除条目。匹配 content 或 old_text。
  consolidate — 合并条目（请通过 remove + add 手动操作）。

变更立即持久化，将在下一次会话的 system prompt 中生效。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'replace', 'remove', 'consolidate'] },
        target: { type: 'string', enum: ['memory', 'user', 'workspace'] },
        content: { type: 'string' },
        old_text: { type: 'string' },
        new_text: { type: 'string' },
      },
      required: ['action'],
    },
    isReadOnly: false,
    isConcurrencySafe: false,
    async call(input) {
      switch (input.action) {
        case 'add':
          return (await provider.add(input.target, input.content)).message;
        case 'replace': {
          const newText = input.new_text ?? input.content ?? '';
          return (await provider.replace(input.target, input.old_text, newText)).message;
        }
        case 'remove':
          return (await provider.remove(input.target, input.old_text || input.content)).message;
        case 'consolidate':
          return '请通过 remove + add 的方式合并相关条目。';
        default:
          return `未知操作：${input.action}`;
      }
    },
  });
}
