# 自动更新机制重新设计 — 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将自动更新从"手动下载 + 右下角 toast"改为"后台静默下载 + 侧边栏右上角 primary 按钮（带确认对话框）"。

**Architecture:** 后端 `electron/updater.ts` 开启 `autoDownload`，对下载失败做静默重试（纯函数 `shouldRetry` 可单测）。前端新建 `UpdateButton`（始终挂载，仅在 `status==='downloaded'` 渲染按钮 + 确认对话框 + error toast），通过 `NavRail` 的 `showUpdateButton` prop 仅在主实例渲染（避免 overlay 实例重复）。删除旧的右下角 toast，About 页保留检查按钮并细化内联状态。

**Tech Stack:** Electron 40 + electron-updater、Next.js App Router、React 19、Radix AlertDialog、Tailwind、i18n（en.ts 为 source of truth）、`node:test` 单元测试。

**Spec:** `docs/superpowers/specs/2026-06-17-update-redesign-design.md`

---

## 关键约束（来自 AGENTS.md）

- 业务组件禁止原生 `<button>` → 用 `@/components/ui/button`
- 禁止 `lucide-react` → 用 `@/components/ui/icon`
- 业务文件 ≤500 行
- 原始颜色需 `// lint-allow-raw-color`；优先用语义色（`text-primary` / `text-destructive`）
- Import 顺序：React → 第三方 → 内部组件 → 内部 hooks/lib → type
- 测试用 `node:test` + `node:assert/strict`，相对导入路径
- 单元测试只测纯逻辑（无 React 渲染测试基础设施）
- i18n：`en.ts` 加 key 后类型自动推导，`zh.ts` 必须同步加同 key

## 文件结构总览

| 文件 | 动作 | 职责 |
|------|------|------|
| `src/lib/update-retry.ts` | 新建 | `shouldRetry` 纯函数 + 常量（可单测、被 electron 引用） |
| `src/__tests__/unit/update-retry.test.ts` | 新建 | 纯函数单元测试 |
| `electron/updater.ts` | 修改 | `autoDownload=true` + 静默重试逻辑 |
| `src/i18n/en.ts` | 修改 | 新增 7 个 update.* key |
| `src/i18n/zh.ts` | 修改 | 同步 7 个 key |
| `src/components/layout/UpdateButton.tsx` | 新建 | 按钮确认对话框 + error toast |
| `src/components/layout/NavRail.tsx` | 修改 | `showUpdateButton` prop + aside relative |
| `src/components/layout/AppShell.tsx` | 修改 | 主 NavRail 传 prop + 移除 UpdateNotification |
| `src/components/ui/UpdateNotification.tsx` | 删除 | 旧右下角 toast |
| `src/components/settings/AboutSection.tsx` | 修改 | 内联状态细化（downloaded/downloading/error） |

---

### Task 1: `shouldRetry` 纯函数 + 单元测试

**Files:**
- Create: `src/lib/update-retry.ts`
- Test: `src/__tests__/unit/update-retry.test.ts`

- [ ] **Step 1: 写失败测试**

创建 `src/__tests__/unit/update-retry.test.ts`：

```ts
/**
 * Tests for update download retry decision logic.
 *
 * Run with: npx tsx --test src/__tests__/unit/update-retry.test.ts
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldRetry,
  MAX_DOWNLOAD_RETRIES,
} from '../../lib/update-retry';

describe('shouldRetry', () => {
  it('returns true when update available and under retry limit', () => {
    assert.equal(shouldRetry(true, 0, MAX_DOWNLOAD_RETRIES), true);
    assert.equal(shouldRetry(true, 1, MAX_DOWNLOAD_RETRIES), true);
    assert.equal(shouldRetry(true, 2, MAX_DOWNLOAD_RETRIES), true);
  });

  it('returns false when retry count reaches the limit', () => {
    assert.equal(shouldRetry(true, 3, MAX_DOWNLOAD_RETRIES), false);
    assert.equal(shouldRetry(true, 4, MAX_DOWNLOAD_RETRIES), false);
  });

  it('returns false when no update is available (e.g. check-phase error)', () => {
    assert.equal(shouldRetry(false, 0, MAX_DOWNLOAD_RETRIES), false);
    assert.equal(shouldRetry(false, 5, MAX_DOWNLOAD_RETRIES), false);
  });

  it('respects a custom maxRetries boundary', () => {
    assert.equal(shouldRetry(true, 0, 1), true);
    assert.equal(shouldRetry(true, 1, 1), false);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx tsx --test src/__tests__/unit/update-retry.test.ts`
Expected: FAIL — `Cannot find module '../../lib/update-retry'`

- [ ] **Step 3: 写最小实现**

创建 `src/lib/update-retry.ts`：

```ts
export const MAX_DOWNLOAD_RETRIES = 3;
export const RETRY_DELAY_MS = 5_000;

/**
 * Decide whether a failed download should be silently retried.
 *
 * Only retries errors that occur after an update has been confirmed
 * available (download-phase errors). Check-phase errors (e.g. network
 * down during `checkForUpdates`) must not trigger download retries.
 */
export function shouldRetry(
  hasUpdateAvailable: boolean,
  retryCount: number,
  maxRetries: number,
): boolean {
  return hasUpdateAvailable && retryCount < maxRetries;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx tsx --test src/__tests__/unit/update-retry.test.ts`
Expected: PASS（4 tests）

- [ ] **Step 5: 提交**

```bash
git add src/lib/update-retry.ts src/__tests__/unit/update-retry.test.ts
git commit -m "feat(update): add shouldRetry pure function for download retry logic"
```

---

### Task 2: 后端 `electron/updater.ts` — 自动下载 + 静默重试

**Files:**
- Modify: `electron/updater.ts`

- [ ] **Step 1: 改 `autoDownload` 并引入重试模块**

把第 6 行 `autoUpdater.autoDownload = false;` 改为 `true`，并在文件顶部 import 之后加入重试常量引入与模块级状态。

将：

```ts
import type { UpdateStatusEvent } from '../src/types/electron';

autoUpdater.autoDownload = false;
autoUpdater.autoRunAppAfterInstall = true;

let win: BrowserWindow | null = null;
let isChecking = false;
const MIN_CHECK_INTERVAL = 5 * 1000; // 5 seconds
let lastCheckTime = 0;
const HOURLY_CHECK_INTERVAL = 60 * 60 * 1000; // 1 hour
let hourlyCheckTimer: NodeJS.Timeout | null = null;
```

替换为：

```ts
import type { UpdateStatusEvent } from '../src/types/electron';
import {
  shouldRetry,
  MAX_DOWNLOAD_RETRIES,
  RETRY_DELAY_MS,
} from '../src/lib/update-retry';

autoUpdater.autoDownload = true;
autoUpdater.autoRunAppAfterInstall = true;

let win: BrowserWindow | null = null;
let isChecking = false;
const MIN_CHECK_INTERVAL = 5 * 1000; // 5 seconds
let lastCheckTime = 0;
const HOURLY_CHECK_INTERVAL = 60 * 60 * 1000; // 1 hour
let hourlyCheckTimer: NodeJS.Timeout | null = null;

// Download retry state — only download-phase errors are retried silently.
let hasUpdateAvailable = false;
let downloadRetryCount = 0;
```

- [ ] **Step 2: 在 `update-available` 事件里标记 hasUpdateAvailable**

将 `update-available` handler：

```ts
  autoUpdater.on('update-available', (info) => {
    isChecking = false;
    sendStatus({
      status: 'available',
      info: {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      },
      lastCheckTime,
    });
  });
```

替换为：

```ts
  autoUpdater.on('update-available', (info) => {
    isChecking = false;
    hasUpdateAvailable = true;
    sendStatus({
      status: 'available',
      info: {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      },
      lastCheckTime,
    });
  });
```

- [ ] **Step 3: 在 `update-downloaded` 事件里重置重试状态**

将 `update-downloaded` handler：

```ts
  autoUpdater.on('update-downloaded', (info) => {
    sendStatus({
      status: 'downloaded',
      info: {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      },
      lastCheckTime,
    });
  });
```

替换为：

```ts
  autoUpdater.on('update-downloaded', (info) => {
    hasUpdateAvailable = false;
    downloadRetryCount = 0;
    sendStatus({
      status: 'downloaded',
      info: {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      },
      lastCheckTime,
    });
  });
```

- [ ] **Step 4: 重写 `error` handler 加入静默重试**

将 `error` handler：

```ts
  autoUpdater.on('error', (err) => {
    isChecking = false;
    console.error('[updater] ===== ERROR =====');
    console.error('[updater] Error message:', err.message);
    console.error('[updater] Error name:', err.name);
    console.error('[updater] Error stack:', err.stack);
    console.error('[updater] Current feedURL:', autoUpdater.getFeedURL?.() || 'unknown');
    console.error('[updater] ===================');
    sendStatus({ status: 'error', error: err.message, lastCheckTime });
  });
```

替换为：

```ts
  autoUpdater.on('error', (err) => {
    isChecking = false;
    console.error('[updater] ===== ERROR =====');
    console.error('[updater] Error message:', err.message);
    console.error('[updater] Error name:', err.name);
    console.error('[updater] Error stack:', err.stack);
    console.error('[updater] Current feedURL:', autoUpdater.getFeedURL?.() || 'unknown');
    console.error('[updater] ===================');

    if (shouldRetry(hasUpdateAvailable, downloadRetryCount, MAX_DOWNLOAD_RETRIES)) {
      downloadRetryCount += 1;
      console.log(
        `[updater] Download failed — retrying ${downloadRetryCount}/${MAX_DOWNLOAD_RETRIES} in ${RETRY_DELAY_MS / 1000}s (silent)`,
      );
      setTimeout(() => {
        autoUpdater.downloadUpdate().catch((retryErr) => {
          console.error('[updater] Retry attempt failed:', retryErr.message);
        });
      }, RETRY_DELAY_MS);
      return;
    }

    sendStatus({ status: 'error', error: err.message, lastCheckTime });
  });
```

- [ ] **Step 5: 类型检查 + electron 构建**

Run: `npm run typecheck`
Expected: PASS（注意 electron/ 不在主 tsconfig，但 esbuild 会编译；typecheck 若报 electron/ 错误，运行 `npm run electron:pack` 验证编译）

Run（验证 electron 编译）: `node scripts/build-electron.mjs`
Expected: 编译成功，`dist-electron/updater.js` 生成

- [ ] **Step 6: 提交**

```bash
git add electron/updater.ts
git commit -m "feat(update): enable auto-download with silent retry on failure"
```

---

### Task 3: i18n 文案

**Files:**
- Modify: `src/i18n/en.ts`（在 update 区块末尾追加）
- Modify: `src/i18n/zh.ts`（同步追加）

- [ ] **Step 1: en.ts 追加新 key**

在 `src/i18n/en.ts` 现有 `'update.updateFailed': 'Update Failed',` 行之后追加：

```ts
  'update.apply': 'Update',
  'update.confirmTitle': 'Apply Update',
  'update.confirmDesc': 'Restart the app to finish installing Yi-One v{version}?',
  'update.downloadFailed': 'Update download failed. Please try again later.',
  'update.downloadingStatus': 'Downloading in background…',
  'update.readyStatus': 'v{version} is ready',
  'update.failedStatus': 'Update failed. Please try again later.',
```

- [ ] **Step 2: zh.ts 同步追加**

在 `src/i18n/zh.ts` 现有 `'update.updateFailed': '更新失败',` 行之后追加（顺序与 en.ts 完全一致）：

```ts
  'update.apply': '更新',
  'update.confirmTitle': '应用更新',
  'update.confirmDesc': '将重启应用以完成 Yi-One v{version} 的安装，确定吗？',
  'update.downloadFailed': '更新下载失败，请稍后重试',
  'update.downloadingStatus': '后台下载中…',
  'update.readyStatus': 'v{version} 已就绪',
  'update.failedStatus': '更新失败，请稍后重试',
```

- [ ] **Step 3: 类型检查（验证 TranslationKey 推导 + zh 完整性）**

Run: `npm run typecheck`
Expected: PASS（若 zh.ts 缺 key 会因 `Record<TranslationKey, string>` 报错）

- [ ] **Step 4: 提交**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(update): add i18n keys for new update button and status"
```

---

### Task 4: 新建 `UpdateButton.tsx`

**Files:**
- Create: `src/components/layout/UpdateButton.tsx`

- [ ] **Step 1: 写组件**

创建 `src/components/layout/UpdateButton.tsx`：

```tsx
'use client';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useUpdater } from '@/hooks/useUpdater';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';

export function UpdateButton() {
  const { status, info, error, quitAndInstall } = useUpdater();
  const { t } = useTranslation();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const lastErrorRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (status === 'error' && error && error !== lastErrorRef.current) {
      lastErrorRef.current = error;
      showToast({ type: 'error', message: t('update.downloadFailed') });
    }
    if (status !== 'error') {
      lastErrorRef.current = undefined;
    }
  }, [status, error, t]);

  const handleConfirm = async () => {
    setRestarting(true);
    try {
      await quitAndInstall();
    } catch {
      setRestarting(false);
      setConfirmOpen(false);
    }
  };

  if (status !== 'downloaded') return null;

  return (
    <>
      <Button
        variant="default"
        size="sm"
        className="absolute top-3 right-2 z-30"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        onClick={() => setConfirmOpen(true)}
      >
        {t('update.apply')}
      </Button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('update.confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('update.confirmDesc', { version: info?.version || '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restarting}>
              {t('common.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirm} disabled={restarting}>
              {restarting ? '…' : t('update.apply')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
```

- [ ] **Step 2: 类型检查 + lint**

Run: `npm run typecheck`
Expected: PASS

Run: `npm run lint`
Expected: PASS（layout/ 允许用 hooks/lib/ui；Button 来自 ui/；无原生 button）

- [ ] **Step 3: 提交**

```bash
git add src/components/layout/UpdateButton.tsx
git commit -m "feat(update): add UpdateButton with confirm dialog and error toast"
```

---

### Task 5: `NavRail.tsx` 集成 UpdateButton

**Files:**
- Modify: `src/components/layout/NavRail.tsx`

- [ ] **Step 1: 给 NavRailProps 加 `showUpdateButton` prop**

将 interface：

```ts
interface NavRailProps {
  open: boolean;
  width?: number;
  onSessionSelected?: () => void;
}
```

替换为：

```ts
interface NavRailProps {
  open: boolean;
  width?: number;
  onSessionSelected?: () => void;
  showUpdateButton?: boolean;
}
```

- [ ] **Step 2: 解构 prop 并 import UpdateButton**

在 import 区块（`SessionListSection` import 之后、`TranslationKey` type import 之前）加入：

```ts
import { UpdateButton } from "@/components/layout/UpdateButton";
```

将组件签名：

```ts
export const NavRail = memo(function NavRail({ open, width = 240, onSessionSelected }: NavRailProps) {
```

替换为：

```ts
export const NavRail = memo(function NavRail({ open, width = 240, onSessionSelected, showUpdateButton = false }: NavRailProps) {
```

- [ ] **Step 3: aside 加 relative 并渲染 UpdateButton**

将 `<aside>` 开标签：

```tsx
    <aside
      className={cn(
        "flex shrink-0 flex-col overflow-hidden bg-sidebar transition-[width] duration-200",
      )}
      style={{ width: open ? width : 0 }}
    >
      {open && (
```

替换为：

```tsx
    <aside
      className={cn(
        "relative flex shrink-0 flex-col overflow-hidden bg-sidebar transition-[width] duration-200",
      )}
      style={{ width: open ? width : 0 }}
    >
      {showUpdateButton && <UpdateButton />}
      {open && (
```

- [ ] **Step 4: 类型检查 + lint**

Run: `npm run typecheck`
Expected: PASS

Run: `npm run lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/components/layout/NavRail.tsx
git commit -m "feat(update): render UpdateButton in NavRail via showUpdateButton prop"
```

---

### Task 6: AppShell 接线 + 删除 UpdateNotification

**Files:**
- Modify: `src/components/layout/AppShell.tsx`
- Delete: `src/components/ui/UpdateNotification.tsx`

- [ ] **Step 1: 主 NavRail 传入 showUpdateButton**

将 `AppShell.tsx` 中主 NavRail（约 351 行）：

```tsx
              <NavRail
                open={chatListOpen}
                width={SIDEBAR_WIDTH}
              />
```

替换为：

```tsx
              <NavRail
                open={chatListOpen}
                width={SIDEBAR_WIDTH}
                showUpdateButton
              />
```

> 注意：overlay 实例（约 439 行 `<NavRail open={true} width={SIDEBAR_WIDTH} />`）**不改**，保持不传 prop（默认 false），避免双实例重复渲染按钮与重复 error toast。

- [ ] **Step 2: 移除 UpdateNotification 的 import 与渲染**

删除 `AppShell.tsx` 第 18 行：

```ts
import { UpdateNotification } from '@/components/ui/UpdateNotification';
```

删除 `AppShell.tsx` 第 444 行的渲染：

```tsx
          <UpdateNotification />
```

- [ ] **Step 3: 删除 UpdateNotification 组件文件**

Run: `git rm src/components/ui/UpdateNotification.tsx`

- [ ] **Step 4: 确认无残留引用**

Run: `rg "UpdateNotification" src/`
Expected: 无输出（无任何残留引用）

- [ ] **Step 5: 类型检查 + lint**

Run: `npm run typecheck`
Expected: PASS

Run: `npm run lint`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src/components/layout/AppShell.tsx
git commit -m "refactor(update): wire UpdateButton into main sidebar, remove legacy toast"
```

---

### Task 7: AboutSection 内联状态细化

**Files:**
- Modify: `src/components/settings/AboutSection.tsx`

- [ ] **Step 1: 引入 cn 并重写 statusText 逻辑**

将 import 区块第 4 行之后加入 `cn`：

```ts
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Globe, Book, File, Lock, SpinnerGap } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { useUpdater } from "@/hooks/useUpdater";
```

将现有 `statusText` 逻辑：

```ts
  const statusText =
    status === 'checking'
      ? t('settings.checking')
      : status === 'available' || status === 'downloading' || status === 'downloaded'
        ? info?.version
          ? t('settings.updateAvailable', { version: info.version })
          : null
        : status === 'not-available'
          ? t('settings.latestVersion')
          : status === 'error'
            ? null
            : null;
```

替换为（区分 downloading / downloaded / error）：

```ts
  const statusText =
    status === 'checking'
      ? t('settings.checking')
      : status === 'downloading'
        ? t('update.downloadingStatus')
        : status === 'downloaded'
          ? t('update.readyStatus', { version: info?.version || '' })
          : status === 'available'
            ? info?.version
              ? t('settings.updateAvailable', { version: info.version })
              : null
            : status === 'error'
              ? t('update.failedStatus')
              : status === 'not-available'
                ? t('settings.latestVersion')
                : null;

  const statusColor = status === 'error' ? 'text-destructive' : 'text-primary';
```

- [ ] **Step 2: 应用 statusColor 到 span**

将版本行 span：

```tsx
            <p className="text-xs text-muted-foreground mt-0.5">
              v{process.env.NEXT_PUBLIC_APP_VERSION || '0.0.0'}
              {statusText && (
                <span className="ml-2 text-primary">{statusText}</span>
              )}
            </p>
```

替换为：

```tsx
            <p className="text-xs text-muted-foreground mt-0.5">
              v{process.env.NEXT_PUBLIC_APP_VERSION || '0.0.0'}
              {statusText && (
                <span className={cn('ml-2', statusColor)}>{statusText}</span>
              )}
            </p>
```

- [ ] **Step 3: 类型检查 + lint + colors**

Run: `npm run typecheck`
Expected: PASS

Run: `npm run lint`
Expected: PASS

Run: `npm run lint:colors`
Expected: PASS（`text-primary` / `text-destructive` 均为语义色）

- [ ] **Step 4: 提交**

```bash
git add src/components/settings/AboutSection.tsx
git commit -m "feat(update): show granular update status in About section"
```

---

### Task 8: 全量验证

**Files:** 无（仅运行验证）

- [ ] **Step 1: 单元测试**

Run: `npm run test:unit`
Expected: PASS（含新 `update-retry.test.ts`）

- [ ] **Step 2: 完整测试套件**

Run: `npm run test`
Expected: PASS（typecheck + unit）

- [ ] **Step 3: 启动 dev server**

Run: `npm run dev`（后台运行，等待 `Ready in`）
Expected: 服务在 http://localhost:3000 启动

- [ ] **Step 4: 烟雾测试**

另开终端 Run: `npm run test:smoke`
Expected: PASS（~15s）

- [ ] **Step 5: 手动验证（dev 环境，更新流程通常在打包后生效）**

在 dev 中确认：
- 右下角不再有 toast 卡片
- 侧边栏右上角无异常元素（dev 下 `window.electronAPI.updater` 存在但通常 status=idle，按钮不显示）
- Settings → About 页"检查更新"按钮可用，状态文案正常
- 切换中/英文，About 页文案随语言变化

- [ ] **Step 6: 打包验证（可选，确认 electron 编译）**

Run: `node scripts/build-electron.mjs`
Expected: 编译成功，`dist-electron/` 下 updater.js / main.js 生成无报错

- [ ] **Step 7: 最终提交（如有遗留改动）**

```bash
git status
# 若有未提交改动：
git add -A
git commit -m "test(update): finalize verification"
```

---

## Self-Review（计划完成后自查）

**Spec 覆盖：**
- ✅ 后台自动下载（`autoDownload=true`）→ Task 2
- ✅ 下载过程完全静默 → Task 2（不发 downloading UI；UpdateButton 只在 downloaded 渲染）
- ✅ 静默重试 3 次后 toast → Task 2 + Task 4（error toast）
- ✅ NavRail 右上角 primary 按钮 → Task 4 + Task 5
- ✅ 文案跟随语言 → Task 3（i18n）+ Task 4（useTranslation）
- ✅ 点击弹确认对话框 → Task 4（AlertDialog）
- ✅ 删除右下角 toast → Task 6
- ✅ About 保留检查按钮 + 内联状态 → Task 7

**Placeholder 扫描：** 无 TBD/TODO；每个代码步骤含完整代码。

**类型一致性：** `shouldRetry(hasUpdateAvailable, retryCount, maxRetries)` 在 lib/test/updater 中签名一致；`UpdateButton` 使用 `useUpdater` 返回的 `status/info/error/quitAndInstall` 与 hook 定义一致；`NavRailProps.showUpdateButton` 在定义、解构、AppShell 调用处一致。

**潜在风险已处理：**
- AppShell 双 NavRail 实例 → `showUpdateButton` prop 仅主实例传入
- UpdateButton 必须 hooks 在前 → 早返回在 hooks 之后
- error toast 去重 → `lastErrorRef`
- aside 非定位上下文 → 加 `relative`
