# 自动更新机制重新设计

> 日期：2026-06-17
> 状态：已批准（待实现）
> 范围：客户端自动更新流程与 UI

## 背景与动机

当前自动更新流程存在两个问题：

1. **打断式交互**：`autoDownload = false`，发现新版本后右下角弹出 toast 卡片，需用户手动点击"下载并安装"才会下载。
2. **UI 占位突兀**：`UpdateNotification.tsx` 是固定在右下角的浮层卡片，占据视觉焦点，与"后台静默"的用户预期不符。

目标：改为**后台静默下载**，下载完成后在侧边栏右上角出现一个 primary 色的"更新/Update"按钮，点击后弹确认对话框再重启应用。

## 设计决策（已与用户确认）

| 决策点 | 选择 |
|--------|------|
| 下载阶段 | 完全静默，无任何可见反馈 |
| 下载失败 | 静默重试 3 次，全部失败后弹 toast |
| 下载完成提示 | NavRail 右上角出现 primary 按钮 |
| 按钮文案 | 跟随当前语言（`更新` / `Update`） |
| 点击行为 | 弹确认对话框，确认后 `quitAndInstall` |
| 旧右下角 toast | **删除** |
| About 页"检查更新"按钮 | **保留**，下方加内联状态行 |

方案选择：**方案 A（最小化改动）**——保留现有 `UpdateStatusEvent` 状态模型与 IPC 契约，改动精准。不做状态类型重构（方案 B），不做角标方案（方案 C，发现性差）。

## 架构与数据流

### 流程变更

```
旧: idle → checking → available(等用户点下载) → downloading → downloaded
新: idle → checking → available ─自动下载→ downloading → downloaded  [全程静默]
                                                              │
                                          status='downloaded' 时 NavRail 右上角出现"更新"按钮
```

### 改动文件清单

| 文件 | 动作 | 说明 |
|------|------|------|
| `electron/updater.ts` | 修改 | `autoDownload=true`；加静默重试；下载完成/失败阈值时通知渲染进程 |
| `src/hooks/useUpdater.ts` | 微调 | 基本不变（已暴露 `status/downloaded`） |
| `src/components/ui/UpdateNotification.tsx` | **删除** | 右下角 toast 卡片 |
| `src/components/layout/AppShell.tsx` | 修改 | 移除 `<UpdateNotification />` 引用 |
| `src/components/layout/UpdateButton.tsx` | **新建** | NavRail 右上角 primary 按钮 + 确认对话框 + 失败 toast |
| `src/components/layout/NavRail.tsx` | 修改 | 在 `<aside>` 右上角渲染 `<UpdateButton />` |
| `src/components/settings/AboutSection.tsx` | 修改 | 保留"检查更新"按钮，下方加内联状态行 |
| `src/i18n/{en,zh}.ts` | 修改 | 新增/调整文案 key |

### 数据流

- 主进程 `autoUpdater` 事件 → `sendStatus(UpdateStatusEvent)` → IPC `updater:status` → `useUpdater` hook → `UpdateButton` 仅在 `status === 'downloaded'` 时渲染
- 点击按钮 → 本地弹 `AlertDialog` → 确认后调 `quitAndInstall()` IPC
- 下载失败阈值 → `status: 'error'` → `UpdateButton` 内 `showToast`

## 后端改动（`electron/updater.ts`）

### 开启自动下载

`autoUpdater.autoDownload = false` → `true`。

触发链：`checkForUpdates()` 发现 `update-available` → electron-updater 自动开始下载 → `download-progress` / `update-downloaded` 事件照常发 status。下载过程对 UI 透明（`useUpdater` 不渲染 `downloading` 状态）。

### 静默重试逻辑

新增模块级状态与常量：

```ts
let downloadRetryCount = 0;
const MAX_DOWNLOAD_RETRIES = 3;
let hasUpdateAvailable = false;
```

重试决策抽成纯函数以便单元测试：

```ts
export function shouldRetry(
  hasUpdateAvailable: boolean,
  retryCount: number,
  maxRetries: number,
): boolean {
  return hasUpdateAvailable && retryCount < maxRetries;
}
```

事件处理：

- `update-available`：`hasUpdateAvailable = true`
- `update-downloaded`：`hasUpdateAvailable = false`；`downloadRetryCount = 0`；发 `status: 'downloaded'`
- `error`：若 `shouldRetry(hasUpdateAvailable, downloadRetryCount, MAX_DOWNLOAD_RETRIES)` 为真：
  - `downloadRetryCount++`
  - 延迟 5 秒后 `autoUpdater.downloadUpdate()`（固定间隔，不做指数退避）
  - 重试期间不发 `status: 'error'`（保持静默）
  - 若达到阈值（`downloadRetryCount >= MAX_DOWNLOAD_RETRIES`）：停止重试，发 `status: 'error'` 触发渲染进程 toast
- 其他 error（非下载阶段，如检查失败）：照旧发 `status: 'error'`，不重试

### 保留的现有逻辑

- 初始检查 + 每小时定时检查：不变
- `handleCheckForUpdates`（手动检查，供 About 页调用）：不变
- `handleDownloadUpdate`：保留（作为手动重试入口，UI 不主动调用）
- 节流逻辑：不变

## 前端组件

### 新建 `src/components/layout/UpdateButton.tsx`

**职责**：监听 `useUpdater`，仅在 `status === 'downloaded'` 时在 NavRail 右上角显示 primary 按钮；点击弹确认对话框；失败阈值时弹 toast。

结构：

```
UpdateButton
├─ useUpdater() → { status, info, error, quitAndInstall }
├─ 仅 status === 'downloaded' 时渲染按钮
│   ├─ 样式：Button variant="default"(primary) size="sm"
│   ├─ 文案：t('update.apply')  // 中文"更新" / 英文"Update"
│   ├─ WebkitAppRegion: 'no-drag'（位于窗口拖拽区）
│   └─ onClick → 打开 AlertDialog
├─ AlertDialog（用现有 alert-dialog.tsx）
│   ├─ 标题：t('update.confirmTitle')        // "应用更新"
│   ├─ 描述：t('update.confirmDesc', {version})  // "将重启应用以完成 Yi-One v{version} 的安装，确定吗？"
│   ├─ 确认：调 quitAndInstall()，disabled+显示"…"防止重复点击
│   └─ 取消：关闭对话框
└─ useEffect 监听 status==='error' 且 error 存在
    └─ showToast({ type:'error', message: t('update.downloadFailed') })
```

**自包含**：确认对话框和 toast 都在组件内部处理，不污染父层。toast 的 `useEffect` 需用 ref 去重，避免同一 error 触发多次 toast。

**组件挂载约定（关键）**：`UpdateButton` 必须**始终挂载**在 NavRail——所有 hooks（`useUpdater` + error 监听的 `useEffect`）必须在顶部，条件渲染 `if (status !== 'downloaded') return null` 放在 hooks 之后。否则非 downloaded 状态下 error toast 无法触发。

### `NavRail.tsx` 集成

在 `<aside>` 顶部 nav 区域（`pt-12` 那一层）的**右上角**渲染 `<UpdateButton />`：

- 用绝对定位 `absolute top-3 right-2`，避开 macOS 红绿灯（左上）
- 按钮自身 `WebkitAppRegion: 'no-drag'`
- 当 `status !== 'downloaded'` 时 `UpdateButton` 返回 `null`，不影响布局
- 折叠态（`open === false`）时整个 `<aside>` 宽度为 0，按钮自然隐藏，无需额外处理

### 删除 `UpdateNotification.tsx`

- 删除文件
- 从 `AppShell.tsx` 移除 import（`:18`）和渲染（`:444`）
- 实现时 grep 确认无其他残留引用

### `AboutSection.tsx` 内联状态

保留"检查更新"按钮，按钮下方加一行内联状态文案：

| status | 显示 |
|--------|------|
| `idle` / `not-available` | "已是最新版本 v{当前版本}" |
| `checking` | "检查中…"（按钮 disabled） |
| `downloading` | "后台下载中…"（静默策略下仍可在此处展示，供主动查看） |
| `downloaded` | "v{version} 已就绪" |
| `error` | "更新失败，请稍后重试"（muted/destructive 色） |

About 页是"主动查看详情"入口，NavRail 按钮是"全局一键应用"入口，两者互补。

## i18n 文案（`src/i18n/{en,zh}.ts`）

新增 key：

| key | 中文 | 英文 |
|-----|------|------|
| `update.apply` | 更新 | Update |
| `update.confirmTitle` | 应用更新 | Apply Update |
| `update.confirmDesc` | 将重启应用以完成 Yi-One v{version} 的安装，确定吗？ | Restart the app to finish installing Yi-One v{version}? |
| `update.downloadFailed` | 更新下载失败，请稍后重试 | Update download failed, please try again later |
| `update.latest` | 已是最新版本 v{version} | You're on the latest version v{version} |
| `update.checkingStatus` | 检查中… | Checking… |
| `update.downloadingStatus` | 后台下载中… | Downloading in background… |
| `update.readyStatus` | v{version} 已就绪 | v{version} is ready |
| `update.failedStatus` | 更新失败，请稍后重试 | Update failed, please try again later |

旧 key（`update.restartNow` / `update.installUpdate` / `update.later` / `update.newVersionAvailable` 等）：实现时 grep 确认无残留引用后清理；若仍有引用则保留。

## 测试

### 单元测试（`src/__tests__/unit/`，`node:test`）

- `shouldRetry` 纯函数：测各输入组合（`hasUpdateAvailable` 真假、`retryCount` 与 `maxRetries` 边界）
- `UpdateButton` 状态→是否渲染：测 `status='downloaded'` 渲染、其他状态返回 null

### 手动/烟雾测试（写进实现计划）

- 用本地 feed 验证：下载完成 → 按钮出现 → 点确认 → 重启安装
- 模拟下载失败 → 验证重试 3 次后 toast 出现
- 中英文切换验证按钮文案

## 验证清单（实现完成前必跑）

- `npm run typecheck`
- `npm run lint` + `npm run lint:colors`
- `npm run test:unit`
- `npm run dev` 起服务后 `npm run test:smoke`
- 中英文切换验证按钮文案

## 非目标（YAGNI）

- 不做状态类型重构（保留 `UpdateStatusEvent` 现有状态）
- 不做更新进度在侧边栏的展示（下载过程完全静默）
- 不做更新日志/release notes 展示
- 不做增量更新/差分下载
