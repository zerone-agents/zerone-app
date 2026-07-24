import { defineTool } from '@zerone-agent/open-agent-sdk';
import type { FileMemoryProvider } from './file-provider';
import type { MemoryTarget } from './types';

function toolError(message: string) {
  return { data: message, is_error: true as const };
}

function providerResult(result: { ok: boolean; message: string }) {
  return result.ok ? result.message : toolError(result.message);
}

export function createMemoryTool(provider: FileMemoryProvider, options?: { allowedTargets?: MemoryTarget[]; allowExplicitWorkspace?: boolean }) {
  const explicitWorkspaceHelp = options?.allowExplicitWorkspace
    ? '\n  - Dreaming 新增 workspace 记忆时必须提供 working_directory，并且只能使用当前快照中列出的工作区绝对路径。'
    : '';
  return defineTool({
    name: 'Memory',
    description: `管理跨会话持久记忆。变更立即持久化，下次会话生效。

## 记忆目标

memory（全局长期记忆）：跨项目共享知识。
  记录：技术栈与版本、项目约定与规范、通用环境事实、用户纠正过的错误推断、反复出现的模式或团队规则。
  不记录：仅当前会话有效的临时信息、当前工作区独有的局部配置、用户个人偏好。

user（用户画像）：用户偏好与习惯。
  记录：沟通风格、技术偏好、工作习惯、明确说过的"我喜欢/不要/总是/从不..."。
  不记录：单次情绪或临时决定、无关私人信息、未确认的猜测。

workspace（工作区记忆）：与当前工作目录绑定的局部知识。**仅当当前会话存在工作区目录时才可写入。**
  记录：本地配置（如 .zerone/mcp.json、本地脚本、环境变量文件）、目录文件结构约定、仅在此目录生效的构建/运行/测试命令、未沉淀为通用规则的临时调试经验。
  不记录：跨项目通用事实（放 memory）、用户个人偏好（放 user）、一次性调试命令。
  生命周期：目录绑定；质量足够高时由 Dreaming 晋升为 memory。

系统提示词 \u003cmemories\u003e XML 快照与 target 对应关系：
- \u003cglobal_memory\u003e = target:memory
- \u003cuser_profile\u003e = target:user
- \u003cworkspace_memory\u003e = target:workspace

写入时选对 target；读取时对应 XML 段自动出现在系统提示词中。

## 何时调用

出现以下信号时主动调用：
1. 用户明确表达偏好或习惯："我喜欢..."、"以后不要..."、"默认用..."
2. 用户确认事实性约定："这个项目用..."、"我们的规范是..."、"部署在..."
3. 用户纠正了你的推断，或之前猜错现在得到正确答案
4. 当前工作区特有的局部信息
5. 意识到之前关于用户/项目的假设错误 → 立即 replace 更新

不记录：一次性临时信息、当前对话即可用完的上下文、不确定的猜测、用户明确说"不要记"。

## 写入前自检

1. 是否值得跨会话保留？
2. 应写入哪个 target？
3. 快照中是否已有相似或冲突条目？
4. 有冲突时选 replace 还是 remove + add？
5. 是否应以较低重要度写入，避免挤占更重要的记录？

## 操作

add：添加新记忆。必填 target、content。
  - 先检查冲突/过时条目，有则改用 replace。
  - 优先简短独立条目，单条不超过 target 容量上限。
  - 可选 importance（0–100 的整数，默认 50）；越高越优先保留并注入给 Agent。${explicitWorkspaceHelp}

replace：替换已有条目。必填 record_id、expected_revision、new_text。
  - record_id 和 expected_revision 必须取自当前系统提示词 \u003cmemories\u003e 中该条目的 [id=… revision=…] 标记。
  - revision 冲突时重新读取下一轮快照后再决定，不可静默覆盖。

remove：删除已有条目。必填 record_id、expected_revision。
  - 必须取自当前系统提示词 \u003cmemories\u003e 中该条目的 [id=… revision=…] 标记。

## 增量更新

新信息与当前快照条目相关时：
- **独立性较高**：用 add 添加新条目。
  - 例：已有"用户喜欢轻松随和的聊天口吻"，新增"做事严谨负责" → {"action":"add","target":"user","content":"用户做事风格严谨负责"}
- **相关性较高**：用 replace 合并进旧条目，并传入该条目的 record_id 与 expected_revision。

禁止 add 一条包含旧信息完整内容的新条目，避免重复。

## 容量管理

target 使用率超过 80% 时，优先删除过时条目或合并精简条目，再添加新内容。

## 示例

1. 用户说"我喜欢用 TypeScript"
   → {"action":"add","target":"user","content":"用户偏好使用 TypeScript"}

2. 用户确认技术栈，使用快照中条目的 id 和 revision 更新
   → {"action":"replace","record_id":"...","expected_revision":3,"new_text":"项目使用 TypeScript"}

3. 工作区使用本地脚本 start-dev.sh
   → {"action":"add","target":"workspace","content":"本项目使用 ./start-dev.sh 启动开发服务器"}

4. 删除过时配置
   → {"action":"remove","record_id":"...","expected_revision":3}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'replace', 'remove'] },
        target: { type: 'string', enum: ['memory', 'user', 'workspace'] },
        content: { type: 'string' },
        record_id: { type: 'string' },
        expected_revision: { type: 'number' },
        importance: { type: 'number', minimum: 0, maximum: 100, multipleOf: 1 },
        new_text: { type: 'string' },
        ...(options?.allowExplicitWorkspace ? { working_directory: { type: 'string' } } : {}),
      },
      required: ['action'],
    },
    isReadOnly: false,
    isConcurrencySafe: false,
    async call(input) {
      const target = input.target as MemoryTarget | undefined;
      if (options?.allowedTargets?.length && target && !options.allowedTargets.includes(target)) {
        return toolError(`当前工具仅允许操作以下 target：${options.allowedTargets.join('、')}。`);
      }
      switch (input.action) {
        case 'add':
          if (!target) return toolError('add 必须提供 target。');
          if (target === 'workspace' && options?.allowExplicitWorkspace) {
            if (typeof input.working_directory !== 'string' || !input.working_directory.trim()) {
              return toolError('Dreaming add target=workspace 必须提供 working_directory。');
            }
            return providerResult(await provider.addToWorkspace(
              input.working_directory,
              typeof input.content === 'string' ? input.content : '',
              input.importance,
            ));
          }
          return providerResult(await provider.add(target, typeof input.content === 'string' ? input.content : '', input.importance));
        case 'replace': {
          if (typeof input.record_id !== 'string' || typeof input.expected_revision !== 'number') return toolError('replace 必须提供 record_id 和 expected_revision。');
          return providerResult(provider.updateRecord(input.record_id, input.expected_revision, input.new_text ?? input.content ?? '', input.importance));
        }
        case 'remove':
          if (typeof input.record_id !== 'string' || typeof input.expected_revision !== 'number') return toolError('remove 必须提供 record_id 和 expected_revision。');
          return providerResult(provider.removeRecord(input.record_id, input.expected_revision));
        default:
          return toolError(`未知操作：${input.action}`);
      }
    },
  });
}
