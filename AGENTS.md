# AGENTS.md

Yi-One — Codex 的桌面 GUI 客户端，基于 Electron + Next.js。

> 架构细节见 [ARCHITECTURE.md](./ARCHITECTURE.md)，本文件只包含规则和流程。

## Build/Lint/Test 命令

```bash
npm run dev          # 启动开发服务器 (http://localhost:3000)
npm run build        # 生产构建
npm run lint         # ESLint 检查
npm run lint:colors  # 检查业务组件中的裸状态色（green/red/yellow/blue-{400-700}）
npm run typecheck    # TypeScript 类型检查

# 测试命令
npm run test                    # typecheck + 单元测试 (~4s)
npm run test:unit               # 仅单元测试
npm run test:smoke              # 冒烟测试 (~15s, 需要 dev server)
npm run test:e2e                # 完整 E2E (~60s+, 需要 dev server)
npm run test:visual             # 视觉回归测试

# 运行单个单元测试（使用 node:test）
npx tsx --test src/__tests__/unit/provider-resolver.test.ts

# 运行单个 E2E 测试
npx playwright test --grep "test name pattern"
npx playwright test src/__tests__/e2e/example.spec.ts

# Electron 相关
npm run electron:dev            # 启动 Electron 开发模式
npm run electron:pack           # 打包 Electron 应用
```

## 开发规则

**提交前必须详尽测试：**
- 每次提交代码前，必须在开发环境中充分测试所有改动的功能，确认无回归
- 涉及前端 UI 的改动需要实际启动应用验证（`npm run dev` 或 `npm run electron:dev`）
- 涉及构建/打包的改动需要完整执行一次打包流程验证产物可用
- 涉及多平台的改动需要考虑各平台的差异性

**UI 改动必须用 CDP 验证（chrome-devtools MCP）：**
- 修改组件、样式、布局后，必须通过 chrome-devtools MCP 实际验证效果
- 验证流程：`npm run dev` 启动应用 → 用 CDP 打开 `http://localhost:3000` 对应页面 → 截图确认渲染正确 → 检查 console 无报错
- 涉及交互的改动（按钮、表单、导航）需通过 CDP 模拟点击/输入并截图验证

**新增功能前必须详尽调研：**
- 新增功能前必须充分调研相关技术方案、API 兼容性、社区最佳实践
- 涉及 Electron API 需确认目标版本支持情况
- 涉及第三方库需确认与现有依赖的兼容性
- 涉及 Codex SDK 需确认 SDK 实际支持的功能和调用方式

**Worktree 隔离规则：**
- 如果任务设置了 Worktree，所有代码改动只能在该 Worktree 内进行
- 严格禁止跨 Worktree 提交（不得在主目录提交 Worktree 的改动，反之亦然）
- 严格禁止 `git push`，除非用户主动提出
- **端口隔离**：Worktree 启动 dev server 时使用非默认端口（如 `PORT=3001`）

**Commit 信息规范：**
- 标题行使用 conventional commits 格式（feat/fix/refactor/chore 等）
- body 中按文件或功能分组，说明改了什么、为什么改、影响范围
- 修复 bug 需说明根因；架构决策需简要说明理由

## 代码风格

**Import 顺序：**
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
// 6. 类型（从 @/types 导入）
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
- 使用 `type` 导入类型：`import type { Message } from '@/types'`
- 避免显式 `any`；必要时用 `unknown` + 类型守卫
- 组件 props 必须定义类型接口
- 函数返回类型可省略（TS 自动推断）

**样式规范：**
- 使用 Tailwind CSS + `cn()` 工具函数合并类名
- 使用语义化状态色 token：`--status-success/warning/error/info-*`，避免裸色
- 业务组件禁止使用 Lucide 图标，使用 `@/components/ui/icon` 入口
- 业务组件禁止使用原生 HTML 控件，使用 `@/components/ui/*`
- 组件文件不超过 500 行（`ui/` 和 `ai-elements/` 豁免）
- 需要裸色时添加 `// lint-allow-raw-color` 注释

**组件分层：**
```
src/components/ui/          → 纯 primitives（Button, Input, Select…）
src/components/patterns/    → 复用展示模式（零副作用，禁止导入 @/hooks/* 和 @/lib/*）
src/components/{feature}/   → 组合 hooks + patterns + 业务状态
src/app/                    → 页面装配
```

**错误处理：**
- API 路由必须有 try-catch 并返回适当的错误响应
- 组件中的异步操作使用 try-catch，避免静默失败
- 错误分类见 `src/lib/error-classifier.ts`（16 类结构化错误）

**文件组织：**
- `src/types/index.ts` — 所有业务类型定义
- `src/lib/` — 核心业务逻辑（无 React 依赖）
- `src/hooks/` — React Hooks
- `src/components/ui/` — Radix 基础组件
- `src/components/patterns/` — 纯展示组件（零副作用）

**单元测试：**
- 使用 `node:test` + `node:assert/strict`（不使用 Jest）
- 测试文件放 `src/__tests__/unit/*.test.ts`
- 导入路径使用相对路径：`import { foo } from '../../lib/foo'`

## 改动自查

完成代码修改后，在提交前确认：
1. 改动是否涉及 i18n — 是否需要同步 `src/i18n/en.ts` 和 `zh.ts`
2. 改动是否涉及数据库 — 是否需要在 `src/lib/db.ts` 更新 schema 迁移
3. 改动是否涉及类型 — 是否需要更新 `src/types/index.ts`
4. 改动是否涉及已有文档 — 是否需要更新 `docs/handover/` 中的交接文档

## 自检命令

**自检命令（pre-commit hook 会自动执行前三项）：**
- `npm run test` — typecheck + 单元测试（~4s，无需 dev server）
- `npm run test:smoke` — 冒烟测试（~15s，需要 dev server）
- `npm run test:e2e` — 完整 E2E（~60s+，需要 dev server）

修改代码后，commit 前至少确保 `npm run test` 通过。
涉及 UI 改动时额外运行 `npm run test:smoke`。

## 发版

**发版流程：** 更新 package.json version → `npm install` 同步 lock → 提交推送 → `git tag v{版本号} && git push origin v{版本号}` → CI 自动构建发布。

**发版纪律：** 禁止自动发版。`git push` + `git tag` 必须等用户明确指示后才执行。

**构建：** macOS 产出 DMG（arm64 + x64），Windows 产出 NSIS 安装包。构建前清理 `rm -rf release/ .next/`。

## 文档

- [ARCHITECTURE.md](./ARCHITECTURE.md) — 项目架构、目录结构、数据流
- `docs/handover/` — 交接文档（架构、数据流、设计决策）
- `docs/exec-plans/` — 执行计划（`active/` 进行中、`completed/` 已完成）
- `docs/research/` — 调研文档

**检索前先读对应目录的 README.md；增删文件后更新索引。**