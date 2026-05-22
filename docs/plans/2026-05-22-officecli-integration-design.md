# officecli 集成设计

**日期:** 2026-05-22
**分支:** feat/officecli-integration
**状态:** 已审批

## 概述

将 officecli（AI 友好的 Office 文档 CLI 工具）集成到 Yi-One 中，作为 bundled 工具在应用首次启动时自动下载安装，并加入 CLI 工具目录供 AI Agent 使用。

## 决策记录

| 决策 | 选择 | 理由 |
|------|------|------|
| 集成方式 | CLI 工具目录 + bundled 打包 | 复用现有检测体系，自动安装 |
| 打包方式 | 首次启动下载 | 不增加应用包体积 |
| 下载来源 | 自托管 CDN | 可控性 |
| 版本策略 | 编译时固定版本 | 稳定可复现 |
| CDN 地址 | 硬编码 + 环境变量可覆盖 | 灵活且简单 |
| 下载时机 | AgentInit 流程中（技能下载后） | 统一初始化体验 |
| 架构方案 | 独立 cli-tools-installer 模块 | 模块化可扩展 |

## 架构设计

### 数据流

```
应用启动 → AgentInitProvider
  → useAgentInit hook
    → 技能下载激活 (existing)
    → bundled 工具安装 (NEW)
      → cli-tools-installer.ensureBundledTool()
        → 检测 ~/.yione/bin/officecli 版本
        → 版本不匹配 → 从 CDN 下载 → 解压安装 → 校验
        → 版本匹配 → 跳过
  → done
```

### 模块设计

#### 1. 类型扩展 (`src/types/index.ts`)

```typescript
interface CliToolBundledConfig {
  cdnBase: string;
  version: string;
  platforms: {
    darwin: { arm64: string; x64: string };
    linux: { x64: string };
    win32: { x64: string };
  };
}

// CliToolDefinition 增加:
bundled?: CliToolBundledConfig;
```

#### 2. CLI 工具目录条目 (`src/lib/cli-tools-catalog.ts`)

添加 officecli 条目，`bundled` 字段包含 CDN 下载配置。

#### 3. 安装器模块 (`src/lib/cli-tools-installer.ts`) — 新建

```
cli-tools-installer.ts
├── ensureBundledTool()    — 检测 → 下载 → 安装 → 校验
├── downloadFromCDN()      — 平台感知的下载
├── installBinary()        — 移动 + chmod
├── verifyInstallation()   — 运行 --version
└── getInstalledVersion()  — 读取 ~/.yione/bin/.{tool}-version
```

#### 4. AgentInit 扩展

`useAgentInit` 状态机增加 `installing-tools` 阶段：
- `loading` → `activating`（技能下载）→ `installing-tools`（bundled 工具）→ `done`
- 进度回调增加工具安装阶段信息

#### 5. AgentActivationModal UI

- 技能下载完成后进度条不清零
- 追加 bundled 工具下载/安装阶段
- 文案：根据语言显示"正在配置内置工具..."

#### 6. CLI 工具检测增强

`cli-tools-detect.ts` 的 `getExpandedPath()` 确保 `~/.yione/bin/` 在 PATH 中。
`cli-tools-context.ts` 的 `buildCliToolsContext()` 会自动包含已安装的 officecli。

### 触及点

| 文件 | 变更类型 | 说明 |
|------|----------|------|
| `src/types/index.ts` | 修改 | 增加 `CliToolBundledConfig`，`CliToolDefinition` 增加 `bundled` |
| `src/lib/cli-tools-catalog.ts` | 修改 | 添加 officecli 条目 |
| `src/lib/cli-tools-installer.ts` | **新建** | 通用 bundled 工具安装器 |
| `src/hooks/useAgentInit.ts` | 修改 | 增加 `installing-tools` 状态 |
| `src/components/layout/AgentActivationModal.tsx` | 修改 | 增加工具安装 UI |
| `src/lib/platform.ts` | 修改/确认 | 确保 `~/.yione/bin/` 在 PATH |
| `src/i18n/en.ts` | 修改 | 新增翻译键 |
| `src/i18n/zh.ts` | 修改 | 新增翻译键 |
| `src/app/api/cli-tools/[id]/install/route.ts` | 修改 | 支持 bundled 工具手动安装 |

### 错误处理

- 下载失败：不阻塞应用启动，在设置页提供重试入口
- 网络超时：60s 超时限制
- 安装失败：清理临时文件，记录错误
- 版本校验失败：删除损坏文件，标记为未安装

### 不做的事（YAGNI）

- 不做 officecli 的自动更新（版本随应用发版走）
- 不做文档预览 UI（仅 CLI 工具集成）
- 不做独立的文档管理页面
- 不修改 Electron 主进程
