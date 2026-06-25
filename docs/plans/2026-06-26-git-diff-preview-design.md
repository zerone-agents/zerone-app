# Git Diff 文件预览设计

- 日期：2026-06-26
- 状态：已确认
- 范围：在 `SessionGitPanel` 点击变更文件行时，复用现有 `/preview` 独立预览窗口展示该文件的 unified diff。

## 背景

`SessionGitPanel` 当前已列出工作区变更文件（路径、状态、增删行数），但文件行不可点击。同时：

- 已存在 `/api/git/status` 路由与 `src/lib/diff-parser.ts`（含 `parseUnifiedDiff` / `alignHunkRows`）。
- 已存在独立的文件预览窗口 `/preview`（`PreviewStandalone.tsx`），通过 `window.electronAPI.preview.open(filePath, baseDir)` 打开。
- 目前没有针对单个文件的 diff API，也没有 diff 视图 UI。

目标是在不破坏现有文件预览的前提下，让预览窗口支持“diff 模式”。

## 设计决策

### 1. 如何告诉预览页渲染 diff 而非文件内容

在现有 `preview.open(filePath, baseDir)` 契约上增加可选 `mode` 字段，支持 `'file' | 'diff'`，默认 `'file'`。该字段会：

- 通过 URL 参数 `&mode=diff` 传给 `/preview` 页面；
- 通过 `preview:navigate` IPC 载荷在窗口复用时传递。

这样现有所有调用方零改动，复用单实例预览窗口（bounds 缓存、macOS titlebar、导航复用）。

### 2. 数据流

```
SessionGitPanel 文件行 onClick
  → window.electronAPI.preview.open(absPath, workingDir, 'diff')
  → IPC 'preview:open'(filePath, baseDir, 'diff')
  → createPreviewWindow 加载 /preview?path=...&baseDir=...&mode=diff
     （若窗口已存在，发送 preview:navigate {filePath, baseDir, mode:'diff'}）
  → /preview 读取 mode，渲染 PreviewStandalone mode="diff"
  → PreviewStandalone 在 diff 模式下请求 /api/git/diff?dir=<repo>&path=<relPath>
  → 用 parseUnifiedDiff / alignHunkRows 解析并渲染 <DiffView>
```

### 3. API 路由 `/api/git/diff`

- 请求：`GET /api/git/diff?dir=<repo>&path=<相对路径>`
- 校验：`dir`、`path` 必填；用 `isPathSafe(dir, join(dir, path))` 防越界。
- 按状态取 diff：
  - 已跟踪修改：合并 `git.diff(['--', path])` + `git.diff(['--cached', '--', path])`。
  - 未跟踪 `?`：构造 `--- /dev/null` → `+++ b/path` 的全增 diff；超大文件截断。
  - 二进制文件：`binary: true`，`diff` 为空。
  - 已删除 `D`：git diff 本身即为全删行，直接返回。
  - 重命名 `R` / `C`：返回 `oldPath`。
- 响应类型 `GitFileDiffResponse`：

```ts
export interface GitFileDiffResponse {
  path: string;
  oldPath?: string;
  status: string;
  diff: string;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
}
```

- 安全限制：diff 文本总大小上限约 1MB，超出截断并 `truncated: true`；未跟踪文件超过 512KB 截断。

### 4. UI 组件

新增 `src/components/preview/DiffView.tsx`：

- 输入：原始 unified diff 文本 + 状态 + `oldPath`。
- 解析：`parseUnifiedDiff(diff)` → 对每个 hunk `alignHunkRows` → 表格渲染。
- 单栏 unified 视图：行号列 + 内容列。
  - 上下文行：默认背景。
  - 删除行：`bg-status-error/10`，行号 `text-status-error-foreground`。
  - 新增行：`bg-status-success/10`，行号 `text-status-success-foreground`。
  - hunk header 淡色背景。
- 保留前导空格；超长行横向滚动；等宽字体。

改造 `PreviewStandalone.tsx`：

- 新增 `mode?: 'file' | 'diff'` prop（默认 `'file'`）。
- diff 模式隐藏编辑/保存/markdown 切换/三点菜单等文件操作，头部只显示文件名与 +N/-M 统计。
- diff 模式下禁用 `useFileWatcher`。
- `onNavigate` 读取 `mode` 并同步 state。

改造 `src/app/preview/page.tsx`：读取 `mode` 查询参数并传给 `PreviewStandalone`。

改造 `SessionGitPanel.tsx`：

- 文件行 `cursor-default` → `cursor-pointer hover:bg-muted/50`。
- 增加 `onClick`：调用 `window.electronAPI?.preview?.open(absPath, workingDirectory, 'diff')`；非 electron 环境降级为 `window.open('/preview?path=...&mode=diff')`。
- 保留 Tooltip 不变。

### 5. Electron 契约改动（3 处）

- `electron/main.ts`：`createPreviewWindow(filePath, baseDir?, mode?)` 在 URL 中加 `&mode=`；`preview:navigate` 载荷加 `mode`；`preview:open` handler 透传第三参数。
- `electron/preload.ts`：`preview.open(filePath, baseDir?, mode?)` 透传第三参数。
- `src/types/electron.d.ts`：相应更新类型签名。

### 6. i18n

在 `src/i18n/en.ts` 与 `zh.ts` 同步新增：

- `git.diffTitle`
- `git.binaryFile`
- `git.noChanges`
- `git.diffTruncated`
- `git.diffLoading`
- `git.diffError`

### 7. 边界情况

| 情况 | 处理 |
|------|------|
| 未跟踪文件 | 全增 diff，截断阈值 512KB |
| 已删除文件 | 渲染全红删除行 |
| 重命名 | 头部显示 `oldPath → path` |
| 二进制 | `binary: true`，显示占位提示 |
| 空 diff | 显示“无未提交更改”占位 |
| 超大 diff | >1MB 截断，顶部提示 |
| 路径越界 | 400 错误 |
| 非 electron | 降级到新标签页打开 `/preview` |

### 8. 测试

- 单元测试：将 diff 构造逻辑（未跟踪文件 → 全增 diff）抽到 `src/lib/git-diff.ts`，用 `node:test` 测试。
- 手动冒烟（需 dev server）：点击 git 面板文件 → 预览窗口显示 diff；点击另一个文件 → 同一窗口切换。
- lint / typecheck：`npm run lint && npm run typecheck`。

## 触及文件

- `electron/main.ts`
- `electron/preload.ts`
- `src/types/electron.d.ts`
- `src/types/index.ts`
- `src/app/api/git/diff/route.ts`（新）
- `src/lib/git-diff.ts`（新）
- `src/components/preview/DiffView.tsx`（新）
- `src/components/preview/PreviewStandalone.tsx`
- `src/app/preview/page.tsx`
- `src/components/chat/SessionGitPanel.tsx`
- `src/i18n/en.ts`
- `src/i18n/zh.ts`

## 决策日志

| 决策 | 选项 | 选择 | 理由 |
|------|------|------|------|
| 预览位置 | Dialog / Drawer / Inline / 复用预览页 | 复用 `/preview` 独立窗口 | 用户明确要求“复用文件预览页面” |
| diff 模式信号 | magic prefix / mode 字段 / 内联面板 | mode 字段 | 契约显式、可扩展、低耦合 |
| 视图样式 | Unified / Split / 可切换 | Unified 单栏 | MVP 最小实现，直接复用 `alignHunkRows` |
| 操作范围 | 仅预览 / 轻量操作 / 完整 git 操作 | 仅预览 | MVP，先解决查看问题 |

## 开放问题

无。
