# Remove Assistant Feature + Add Beta Placeholder Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 完全删除 Assistant 功能实现，在设置页面保留 "助理 (Beta)" 占位入口

**Architecture:** 删除所有 Assistant 相关代码（hooks、组件、API 路由、lib），在 SettingsLayout 中用简单的占位组件替代完整的 AssistantWorkspaceSection

**Tech Stack:** React, TypeScript, Next.js API Routes

---

## Task 1: 创建 Beta 占位组件

**Files:**
- Create: `src/components/settings/AssistantBetaPlaceholder.tsx`

**Step 1: 创建占位组件**

```tsx
"use client";

import { useTranslation } from "@/hooks/useTranslation";

export function AssistantBetaPlaceholder() {
  const { t } = useTranslation();

  return (
    <div className="rounded-lg border border-border/50 p-6">
      <h2 className="text-sm font-medium">{t('settings.assistant')} (Beta)</h2>
      <p className="text-xs text-muted-foreground mt-3">
        此功能正在开发中，敬请期待。
      </p>
    </div>
  );
}
```

**Step 2: 验证组件创建成功**

Run: `ls src/components/settings/AssistantBetaPlaceholder.tsx`

---

## Task 2: 修改 SettingsLayout 引用占位组件

**Files:**
- Modify: `src/components/settings/SettingsLayout.tsx`

**Step 1: 替换 import**

将:
```tsx
import { AssistantWorkspaceSection } from "./AssistantWorkspaceSection";
```
改为:
```tsx
import { AssistantBetaPlaceholder } from "./AssistantBetaPlaceholder";
```

**Step 2: 替换渲染**

将第 106 行:
```tsx
{activeSection === "assistant" && <AssistantWorkspaceSection />}
```
改为:
```tsx
{activeSection === "assistant" && <AssistantBetaPlaceholder />}
```

**Step 3: 验证 typecheck**

Run: `npm run typecheck`
Expected: PASS

---

## Task 3: 删除 Assistant 相关组件文件

**Files:**
- Delete: `src/components/settings/AssistantWorkspaceSection.tsx`
- Delete: `src/components/settings/WorkspaceTabPanels.tsx`
- Delete: `src/components/settings/WorkspaceConfirmDialogs.tsx`
- Delete: `src/components/settings/WorkspaceStatusCards.tsx`
- Delete: `src/components/settings/workspace-types.ts`

**Step 1: 删除文件**

```bash
rm src/components/settings/AssistantWorkspaceSection.tsx
rm src/components/settings/WorkspaceTabPanels.tsx
rm src/components/settings/WorkspaceConfirmDialogs.tsx
rm src/components/settings/WorkspaceStatusCards.tsx
rm src/components/settings/workspace-types.ts
```

**Step 2: 验证文件已删除**

Run: `ls src/components/settings/*.tsx`
Expected: 不包含已删除的文件名

---

## Task 4: 删除 Assistant 相关 hooks

**Files:**
- Delete: `src/hooks/useAssistantTrigger.ts`
- Delete: `src/hooks/useAssistantWorkspace.ts`

**Step 1: 删除文件**

```bash
rm src/hooks/useAssistantTrigger.ts
rm src/hooks/useAssistantWorkspace.ts
```

---

## Task 5: 删除 Assistant 相关 lib

**Files:**
- Delete: `src/lib/assistant-workspace.ts`

**Step 1: 删除文件**

```bash
rm src/lib/assistant-workspace.ts
```

---

## Task 6: 删除 Assistant 相关 API 路由

**Files:**
- Delete: `src/app/api/workspace/` 整个目录

**Step 1: 删除目录**

```bash
rm -rf src/app/api/workspace
```

---

## Task 7: 删除 Assistant 单元测试

**Files:**
- Delete: `src/__tests__/unit/assistant-workspace.test.ts`

**Step 1: 删除文件**

```bash
rm src/__tests__/unit/assistant-workspace.test.ts
```

---

## Task 8: 清理 ChatView 中的 Assistant 引用

**Files:**
- Modify: `src/components/chat/ChatView.tsx`

**Step 1: 删除 import**

删除第 16 行:
```tsx
import { useAssistantTrigger } from '@/hooks/useAssistantTrigger';
```

**Step 2: 删除 state**

删除第 46 行:
```tsx
const [workspaceMismatchPath, setWorkspaceMismatchPath] = useState<string | null>(null);
```

**Step 3: 删除 useAssistantTrigger 调用**

删除第 155-167 行的 `checkAssistantTrigger` 定义:
```tsx
const checkAssistantTrigger = useAssistantTrigger({
  sessionId,
  workingDirectory,
  isStreaming,
  mode,
  currentModel,
  currentProviderId,
  initialMessages,
  handleModeChange,
  buildThinkingConfig,
  sendMessageRef,
  initMetaRef,
});
```

**Step 4: 删除 workspace mismatch effect**

删除第 169-197 行（第一个 useEffect）:
```tsx
// Detect workspace mismatch
useEffect(() => {
  if (!workingDirectory) return;
  let cancelled = false;
  (async () => {
    try {
      const res = await fetch('/api/settings/workspace');
      if (!res.ok || cancelled) return;
      const data = await res.json();
      if (cancelled) return;

      if (data.path && workingDirectory !== data.path) {
        const inspectRes = await fetch(`/api/workspace/inspect?path=${encodeURIComponent(workingDirectory)}`);
        if (!inspectRes.ok || cancelled) return;
        const inspectData = await inspectRes.json();
        if (inspectData.hasAssistantData) {
          setWorkspaceMismatchPath(data.path);
        } else {
          setWorkspaceMismatchPath(null);
        }
      } else {
        setWorkspaceMismatchPath(null);
      }
    } catch {
      // ignore
    }
  })();
  return () => { cancelled = true; };
}, [workingDirectory]);
```

**Step 5: 删除 workspace-switched event listener**

删除第 200-209 行:
```tsx
// Listen for workspace-switched events
useEffect(() => {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent).detail;
    if (detail?.newPath && workingDirectory && workingDirectory === detail.oldPath) {
      setWorkspaceMismatchPath(detail.newPath);
    }
  };
  window.addEventListener('assistant-workspace-switched', handler);
  return () => window.removeEventListener('assistant-workspace-switched', handler);
}, [workingDirectory]);
```

**Step 6: 删除 handleOpenNewAssistant**

删除第 211-228 行:
```tsx
const handleOpenNewAssistant = useCallback(async () => {
  try {
    const model = typeof window !== 'undefined' ? localStorage.getItem('yione:last-model') || '' : '';
    const provider_id = typeof window !== 'undefined' ? localStorage.getItem('yione:last-provider-id') || '' : '';
    const res = await fetch('/api/workspace/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'checkin', model, provider_id }),
    });
    if (res.ok) {
      const data = await res.json();
      window.dispatchEvent(new CustomEvent('session-created'));
      router.push(`/chat/${data.session.id}`);
    }
  } catch (e) {
    console.error('[ChatView] Failed to open assistant session:', e);
  }
}, [router]);
```

**Step 7: 删除 workspace mismatch banner UI**

删除第 450-463 行:
```tsx
{/* Workspace mismatch banner */}
{workspaceMismatchPath && (
  <div className="flex items-center justify-between gap-3 border-b border-status-warning/30 bg-status-warning-muted px-4 py-2">
    <span className="text-xs text-status-warning-foreground">
      {t('assistant.switchedBanner', { path: workspaceMismatchPath })}
    </span>
    <Button
      onClick={handleOpenNewAssistant}
      className="shrink-0 rounded-md bg-status-warning px-3 py-1 text-xs font-medium text-white hover:bg-status-warning/80 transition-colors"
    >
      {t('assistant.openNewAssistant')}
    </Button>
  </div>
)}
```

**Step 8: 删除 MessageInput 的 onAssistantTrigger prop**

找到 `onAssistantTrigger={checkAssistantTrigger}` 并删除整行（约第 501 行）

**Step 9: 验证 typecheck**

Run: `npm run typecheck`
Expected: PASS

---

## Task 9: 清理 MessageInput 中的 Assistant 引用

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`

**Step 1: 删除 props 中的 onAssistantTrigger**

删除 interface 中的 `onAssistantTrigger?: () => void;`（约第 47 行）

删除参数解构中的 `onAssistantTrigger,`（约第 74 行）

**Step 2: 删除 assistantTriggerFired ref 和相关逻辑**

删除约第 185-191 行:
```tsx
// Assistant trigger on first focus
const assistantTriggerFired = useRef(false);
const handleAssistantFocus = useCallback(() => {
  if (!assistantTriggerFired.current && onAssistantTrigger) {
    assistantTriggerFired.current = true;
    onAssistantTrigger();
  }
}, [onAssistantTrigger]);
```

**Step 3: 删除 onFocus handler**

找到 textarea 的 `onFocus={handleAssistantFocus}` 并删除该属性（约第 402 行）

**Step 4: 验证 typecheck**

Run: `npm run typecheck`
Expected: PASS

---

## Task 10: 清理 ChatListPanel 中的 Assistant 引用

**Files:**
- Modify: `src/components/layout/ChatListPanel.tsx`

**Step 1: 删除 import**

删除约第 26 行:
```tsx
import { useAssistantWorkspace } from "@/hooks/useAssistantWorkspace";
```

**Step 2: 删除 hook 调用**

删除约第 113 行:
```tsx
const { workspacePath } = useAssistantWorkspace();
```

（如果 workspacePath 被使用，需要检查并删除相关逻辑）

**Step 3: 搜索 workspacePath 使用**

Run: `grep workspacePath src/components/layout/ChatListPanel.tsx`
如果没有使用，则直接删除。如果有使用，需要一并删除相关代码。

**Step 4: 验证 typecheck**

Run: `npm run typecheck`
Expected: PASS

---

## Task 11: 清理 API chat route 中的 Assistant 引用

**Files:**
- Modify: `src/app/api/chat/route.ts`

**Step 1: 删除 workspace prompt 加载逻辑**

删除约第 218-239 行:
```tsx
// Load assistant workspace prompt if configured
let workspacePrompt = '';
const workspacePath = session.working_directory;
if (workspacePath) {
  try {
    const { loadWorkspaceFiles, assembleWorkspacePrompt } = await import('@/lib/assistant-workspace');
    const files = loadWorkspaceFiles(workspacePath);
    workspacePrompt = assembleWorkspacePrompt(files);
  } catch {
    // Workspace files load failed — don't block chat
  }
}
// Append per-request system prompt...
let finalSystemPrompt = systemPromptOverride || session.system_prompt || undefined;
if (systemPromptAppend) {
  finalSystemPrompt = (finalSystemPrompt || '') + '\n\n' + systemPromptAppend;
}

// Workspace prompt goes first (base personality), session prompt after (task override)
if (workspacePrompt) {
  finalSystemPrompt = workspacePrompt + '\n\n' + (finalSystemPrompt || '');
}
```

改为简化版本（保留 systemPrompt 处理但移除 workspace 相关）:
```tsx
let finalSystemPrompt = systemPromptOverride || session.system_prompt || undefined;
if (systemPromptAppend) {
  finalSystemPrompt = (finalSystemPrompt || '') + '\n\n' + systemPromptAppend;
}
```

**Step 2: 验证 typecheck**

Run: `npm run typecheck`
Expected: PASS

---

## Task 12: 运行完整测试

**Step 1: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 2: 运行 lint**

Run: `npm run lint`
Expected: PASS

**Step 3: 运行单元测试**

Run: `npm run test:unit`
Expected: PASS

---

## Task 13: 提交改动

**Step 1: 查看改动状态**

Run: `git status`

**Step 2: 添加所有改动**

```bash
git add -A
```

**Step 3: 创建提交**

```bash
git commit -m "refactor: remove Assistant feature, add Beta placeholder

- Delete Assistant-related components (AssistantWorkspaceSection, WorkspaceTabPanels, etc.)
- Delete hooks (useAssistantTrigger, useAssistantWorkspace)
- Delete lib/assistant-workspace.ts
- Delete api/workspace/* routes
- Remove Assistant references from ChatView, MessageInput, ChatListPanel, api/chat/route
- Add AssistantBetaPlaceholder component showing '(Beta)' status"
```