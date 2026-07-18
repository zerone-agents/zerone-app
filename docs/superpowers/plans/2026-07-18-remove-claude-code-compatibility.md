# 去除 Claude Code 兼容层 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除 Claude Code CLI 兼容层和过时产品文案，使 Zerone 只通过 open-agent-sdk 与 Provider 配置运行。

**Architecture:** Provider 解析器改为 Agent 运行时中性 API；删除无入口的 CLI 设置与本机 Claude 二进制检测。保留实际模型 ID 和研究资料中的事实性模型比较，但清除产品、运行时、测试和发布元数据对 Claude Code 的依赖。

**Tech Stack:** TypeScript、Next.js API routes、React、node:test、Markdown、electron-builder。

## Global Constraints

- 保留 Anthropic Provider 和真实 `claude-*` 模型 ID。
- 删除 Claude Code CLI 导入、检测、设置、环境变量和产品文案。
- `resolveForAgentRuntime(explicitProvider?: ApiProvider, opts?: ResolveOptions): ResolvedProvider` 替代 `resolveForClaudeCode`。
- 保留 SDK 所需的运行时 `settingSources: ['user', 'project']`；不再将其描述为 Claude Code 专用配置。

---

### Task 1: 使 Provider 解析器与运行时名称中性化

**Files:**
- Modify: `src/lib/provider-resolver.ts`
- Modify: `src/lib/agent-client.ts`
- Modify: `src/lib/agent-client/resolve-config.ts`
- Modify: `src/app/api/chat/compact/route.ts`
- Modify: `src/types/index.ts`
- Test: `src/__tests__/unit/provider-resolver.test.ts`

**Interfaces:**
- Consumes: `resolveProvider(opts)` 的现有解析优先级。
- Produces: `resolveForAgentRuntime(explicitProvider, opts)`，与现有 Provider 解析结果相同但不携带 Claude Code 语义。

- [x] **Step 1: 写入重命名回归测试**

在 `provider-resolver.test.ts` 中导入 `resolveForAgentRuntime`，断言显式 Provider 返回该 Provider，未提供显式 Provider 时返回 `resolveProvider(opts)` 的相同 Provider、model 和 apiType。

- [x] **Step 2: 运行单测确认接口尚不存在**

Run: `npx tsx --test src/__tests__/unit/provider-resolver.test.ts`

Expected: FAIL，提示 `resolveForAgentRuntime` 未导出。

- [x] **Step 3: 重命名运行时解析接口并同步调用方**

在 `provider-resolver.ts` 将函数替换为：

```ts
export function resolveForAgentRuntime(
  explicitProvider?: ApiProvider,
  opts: ResolveOptions = {},
): ResolvedProvider {
  return explicitProvider ? buildResolution(explicitProvider, opts) : resolveProvider(opts);
}
```

将 `agent-client.ts`、`resolve-config.ts`、`compact/route.ts` 和类型注释中的旧名称全部替换为新名称。删除 `ResolvedProvider.settingSources` 属性及其构造赋值；在 `resolve-config.ts` 的 SDK `AgentOptions` 中显式使用 `settingSources: ['user', 'project']`，保留 SDK 的用户与项目配置来源。

- [x] **Step 4: 运行 Provider 解析测试**

Run: `npm run test:unit -- src/__tests__/unit/provider-resolver.test.ts`

Expected: PASS。

### Task 2: 删除 Claude CLI 配置与本机检测

**Files:**
- Delete: `src/components/settings/CliSettingsSection.tsx`
- Modify: `src/components/settings/SettingsLayout.tsx`
- Modify: `src/lib/platform.ts`
- Modify: `electron/terminal-manager.ts`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`
- Modify: `src/types/index.ts`

**Interfaces:**
- Consumes: Settings 侧边栏仅公开 `general`、`providers`、`archive`、`about`。
- Produces: 不存在 `cli` 设置分支、Claude 二进制检测类型或 `CLAUDE_CODE_GIT_BASH_PATH` 专用逻辑。

- [x] **Step 1: 删除无入口的 CLI Settings UI**

删除 `CliSettingsSection.tsx`；从 `SettingsLayout.tsx` 删除 import、`Section` 联合类型中的 `cli` 和 `activeSection === "cli"` 的渲染分支。

- [x] **Step 2: 删除 Claude CLI 检测实现**

从 `platform.ts` 删除 `classifyClaudePath`、`getClaudeCandidatePaths`、`findAllClaudeBinaries`、`ClaudeInstallType`、`ClaudeInstallInfo` 与仅由它们使用的 `execFileSync`、`needsShell`。保留 `getExpandedPath` 和通用 PATH 扩展。

- [x] **Step 3: 删除专用环境变量与翻译键**

从 `terminal-manager.ts` 删除 `CLAUDE_CODE_GIT_BASH_PATH` 的读取；删除两份 i18n 中 `cli.*` 键、Claude installer 注释及所有把 Agent、MCP、Bridge 或权限描述为 Claude 的文案。

- [x] **Step 4: 运行类型检查**

Run: `npm run typecheck`

Expected: PASS，无已删除模块或翻译键引用。

### Task 3: 清理产品文案、发布元数据、测试与旧文档

**Files:**
- Modify: `src/app/layout.tsx`
- Modify: `src/components/settings/ProviderForm.tsx`
- Modify: `src/lib/bridge/bridge-manager/handle-command.ts`
- Modify: `src/lib/bridge/permission-broker.ts`
- Modify: `src/lib/bridge/types.ts`
- Modify: `src/lib/bridge/adapters/telegram-media.ts`
- Modify: `src/lib/bridge/security/validators.ts`
- Modify: `src/lib/cli-tools-catalog.ts`
- Modify: `src/hooks/useProviderModels.ts`
- Modify: `electron-builder.yml`
- Modify: `ARCHITECTURE.md`, `README.md`, `README_CN.md`
- Modify: `src/__tests__/test-plan.md`, `src/__tests__/test-report.md`, `src/__tests__/e2e/chat.spec.ts`, `src/__tests__/e2e/settings.spec.ts`, `src/__tests__/functional-test.ts`, `src/__tests__/helpers.ts`, `src/__tests__/unit/stale-default-provider.test.ts`

**Interfaces:**
- Consumes: Agent、assistant、model 或 Provider 作为用户可见的中性术语。
- Produces: 产品与测试不再断言 “Claude Chat”、“Claude GUI” 或 Claude Code 设置。

- [x] **Step 1: 替换用户可见文案**

使用 `Agent`、`assistant`、`Zerone` 或 `model` 替换不必要的 Claude 提及；保留 `claude-*` 作为模型 ID。将 Bridge 欢迎语改为 “Send any message to interact with Zerone.”，Provider Form 描述改为 “Configure a new API provider.”。

- [x] **Step 2: 更新测试与历史报告**

将测试断言和测试报告中的 `Claude Chat`、`Claude GUI`、Claude CLI 设置标题替换为当前的 Zerone 文案；删除不再存在的 CLI 设置测试步骤。

- [x] **Step 3: 清理发布和技术文档**

将 Electron builder 的应用注释改为 Zerone desktop Agent；移除架构和 README 中不必要的 Claude Code 叙述。研究资料中用于模型比较的事实引用保持不变。

- [x] **Step 4: 验证残留分类**

Run:

```bash
rg -n -i --glob '!node_modules/**' --glob '!package-lock.json' \
  'claude code|claude cli|claude gui|claude chat|CLAUDE_CODE' .
```

Expected: 无产品源码、测试、README、架构或打包配置匹配；仅允许模型 ID 或明确保留的研究资料事实引用。

### Task 4: 全量验证

**Files:**
- Modify: `docs/superpowers/specs/2026-07-18-remove-claude-code-compatibility-design.md`
- Modify: `docs/superpowers/plans/2026-07-18-remove-claude-code-compatibility.md`

**Interfaces:**
- Consumes: Task 1–3 的删除、重命名与文案清理结果。
- Produces: 已验证且可追踪的 Claude Code 兼容层移除。

- [x] **Step 1: 标记计划完成**

将本计划已执行步骤标为 `[x]`，保持设计规范与代码结果一致。

- [x] **Step 2: 执行完整验证**

Run: `npm test && git diff --check`

Expected: 两个命令均以退出码 0 完成。
