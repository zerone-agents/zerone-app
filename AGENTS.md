# AGENTS.md

Yi-One — Codex 的桌面 GUI 客户端，基于 Electron + Next.js。

> 极速架构概览见 [ARCHITECTURE.md](./ARCHITECTURE.md)，本文件只包含规则和流程。

## Build/Lint/Test 命令

```bash
npm run dev          # 启动开发服务器 (http://localhost:3000)
npm run build        # 生产构建
npm run lint         # ESLint 检查
npm run lint:colors  # 检查业务组件裸状态色（green/red/yellow/blue-{400-700}）
npm run typecheck    # TypeScript 类型检查

# 测试命令
npm run test                    # typecheck + 单元测试 (~4s)
npm run test:unit               # 仅单元测试
npm run test:smoke              # 冒烟测试 (~15s, 需要 dev server)
npm run test:e2e                # 完整 E2E (~60s+, 需要 dev server)
npm run test:visual             # 视觉回归测试

# 运行单个单元测试
npx tsx --test src/__tests__/unit/provider-resolver.test.ts

# 运行单个 E2E 测试
npx playwright test --grep "test name pattern"
npx playwright test src/__tests__/e2e/example.spec.ts

# Electron 相关
npm run electron:dev            # 启动 Electron 开发模式
npm run electron:pack           # 打包 Electron 应用
```

## 开发纪律

**提交前必须测试：**
- 每次提交前在开发环境充分测试所有改动，确认无回归
- UI 改动需实际启动应用验证（`npm run dev` 或 `npm run electron:dev`）
- 构建/打包改动需完整执行一次打包流程验证

**新增功能必须调研：**
- 涉及 Electron API 需确认目标版本支持情况
- 涉及第三方库需确认与现有依赖的兼容性
- 涉及 Codex SDK 需确认 SDK 实际支持的功能

**Worktree 隔离规则：**
- Worktree 内的改动只能在该 Worktree 内提交
- 严格禁止跨 Worktree 提交
- 严格禁止 `git push`，除非用户主动提出
- 端口隔离：Worktree dev server 用非默认端口（如 `PORT=3001`）

**Commit 信息规范：**
- 标题行用 conventional commits 格式（feat/fix/refactor/chore）
- body 按文件或功能分组，说明改了什么、为什么改、影响范围

## 代码风格

**Import 顺序（严格遵守）：**
```typescript
// 1. 'use client' 指令（如需要）
'use client';
// 2. React 和框架
import { useRef, useEffect } from 'react';
// 3. 第三方库
import { useStickToBottomContext } from 'use-stick-to-bottom';
// 4. 内部组件（按路径深度排序）
import { Button } from '@/components/ui/button';
import { Conversation } from '@/components/ai-elements/conversation';
// 5. 内部 lib/hooks
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
// 6. 类型（必须用 type 导入）
import type { Message } from '@/types';
```

**命名约定：**
- 组件：PascalCase (`MessageList.tsx`)
- 文件：组件用 PascalCase，lib/hooks 用 kebab-case (`provider-resolver.ts`)
- Hook：camelCase + `use` 前缀 (`useTranslation`)
- 类型接口：PascalCase (`ChatSession`, `FileTreeNode`)
- 常量：UPPER_SNAKE_CASE (`VENDOR_PRESETS`) 或 camelCase（内部常量）
- 函数：camelCase (`getLocalDateString`, `parseDBDate`)

**TypeScript 规范：**
- 严格模式 (`"strict": true`)
- 类型导入必须用 `import type { X } from '@/types'`
- 避免 `any`；必要时用 `unknown` + 类型守卫
- 组件 props 必须定义类型接口
- 函数返回类型可省略（TS 推断）

**样式规范：**
- Tailwind CSS + `cn()` 合并类名
- 语义化状态色：`--status-success/warning/error/info-*`
- 裸色需加 `// lint-allow-raw-color` 注释

**组件分层（严格遵守）：**
```
src/components/ui/          → 纯 primitives（Button, Input, Select…）
src/components/patterns/    → 复用展示模式（禁止导入 @/hooks/* 和 @/lib/*，仅可用 @/lib/utils 的 cn）
src/components/{feature}/   → 组合 hooks + patterns + 业务状态
src/app/                    → 页面装配
```

**ESLint 治理规则（eslint.config.mjs）：**
- 业务组件禁止原生 `<button/input/select/textarea>` → 用 `@/components/ui/*`
- 项目禁止 `lucide-react` → 用 `@phosphor-icons/react`
- 业务组件禁止直接导入 `@phosphor-icons/react` → 用 `@/components/ui/icon`
- patterns/ 层禁止导入 `@/hooks/*` 和 `@/lib/*`（仅 `@/lib/utils` 的 cn）
- 业务组件文件不超过 500 行（ui/ 和 ai-elements/ 豁免）

**错误处理：**
- API 路由必须有 try-catch，返回适当的 JSON 错误响应
- 组件异步操作用 try-catch，禁止静默失败
- 错误分类见 `src/lib/error-classifier.ts`（16 类结构化错误）

**注释风格：**
- 稀疏注释，仅在公共 API 需要时添加 JSDoc
- 内部实现不写注释，靠代码自解释
- 分隔注释用 `// ── Section ──`

**文件组织：**
```
src/types/index.ts     → 所有业务类型
src/lib/               → 核心业务逻辑（无 React 依赖）
src/hooks/             → React Hooks
src/components/ui/     → Radix 基础组件
src/components/patterns/ → 纯展示组件
```

**单元测试：**
- 用 `node:test` + `node:assert/strict`（不使用 Jest）
- 测试文件放 `src/__tests__/unit/*.test.ts`
- 导入路径用相对路径：`import { foo } from '../../lib/foo'`

## 改动自查清单

提交前确认：
1. i18n — 是否需同步 `src/i18n/en.ts` 和 `zh.ts`
2. 数据库 — 是否需在 `src/lib/db.ts` 更新 schema
3. 类型 — 是否需更新 `src/types/index.ts`
4. 文档 — 是否需更新 `docs/handover/` 交接文档

## 自检命令

**pre-commit hook 自动执行：**
- `npm run test` — typecheck + 单元测试（~4s）
- `npm run lint` — ESLint 检查
- `npm run lint:colors` — 裸色检查

**UI 改动额外执行：**
- `npm run test:smoke` — 冒烟测试（~15s，需 dev server）

## 发版

**流程：** 更新 package.json version → `npm install` → 提交推送 → `git tag v{版本号} && git push origin v{版本号}` → CI 自动构建

**纪律：** 禁止自动发版。`git push` + `git tag` 必须等用户明确指示

**构建：** macOS DMG（arm64 + x64），Windows NSIS。构建前清理 `rm -rf release/ .next/`

## 文档索引

| 文档 | 路径 | 内容 |
|------|------|------|
| 架构 | [ARCHITECTURE.md](./ARCHITECTURE.md) | 目录结构、数据流、技术栈 |
| Bridge | `docs/handover/bridge-system.md` | IM 集成架构 |
| Agent 工具 | `docs/handover/agent-tooling-todo-bridge.md` | SDK 工具调用 |
| 技术债务 | `docs/exec-plans/tech-debt-tracker.md` | 已知债务清单 |

**检索前先读对应目录的 README.md；增删文件后更新索引。**