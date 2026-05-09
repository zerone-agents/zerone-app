# 持久化文件预览框打开状态（跟随 Session）实现计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将文件预览框的打开状态（`previewOpen`）和预览文件路径（`previewFile`）改为按 session 持久化，切换 session 时自动恢复对应状态。

**Architecture:** 修改 `AppShell.tsx` 中的状态管理逻辑，将 localStorage key 从全局改为 session-specific（`yione:preview-open:{sessionId}`、`yione:preview-file:{sessionId}`），并通过 `useEffect` 监听 `sessionId` 变化来加载/切换状态。清理旧的全局 key。

**Tech Stack:** React, Next.js, localStorage

---

### Task 1: 读取并理解当前代码

**Files:**
- Read: `src/components/layout/AppShell.tsx`
- Read: `src/hooks/usePanel.ts`

了解当前 `previewOpen`（React state，无持久化）和 `previewFile`（localStorage 全局 key `yione:preview-file`）的实现方式，以及 `sessionId` state 的声明位置。

---

### Task 2: 定义 session-specific 持久化 helper

**Files:**
- Modify: `src/components/layout/AppShell.tsx`

在组件内添加辅助函数：

```typescript
const getPreviewOpenKey = (sid: string) => `yione:preview-open:${sid}`;
const getPreviewFileKey = (sid: string) => `yione:preview-file:${sid}`;
```

---

### Task 3: 修改 previewOpen 初始化逻辑

**Files:**
- Modify: `src/components/layout/AppShell.tsx:52`

将：
```typescript
const [previewOpen, setPreviewOpen] = useState(false);
```

改为：
```typescript
const [previewOpen, setPreviewOpenRaw] = useState(false);
```

后续步骤中会添加 `useEffect` 在 `sessionId` 变化时从 localStorage 加载 `previewOpen`。

---

### Task 4: 修改 previewFile 初始化逻辑

**Files:**
- Modify: `src/components/layout/AppShell.tsx:153-156`

将：
```typescript
const [previewFile, setPreviewFileRaw] = useState<string | null>(() => {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('yione:preview-file');
});
```

改为初始化为 `null`（因为 sessionId 在初始时可能为空，等 sessionId 确定后再加载）：
```typescript
const [previewFile, setPreviewFileRaw] = useState<string | null>(null);
```

---

### Task 5: 实现 sessionId 变化时的状态加载

**Files:**
- Modify: `src/components/layout/AppShell.tsx`

在 `sessionId` state 声明后（约第 88 行附近）添加 `useEffect`：

```typescript
// Load per-session preview state when sessionId changes
useEffect(() => {
  if (typeof window === 'undefined' || !sessionId) {
    setPreviewOpenRaw(false);
    setPreviewFileRaw(null);
    return;
  }
  const openKey = getPreviewOpenKey(sessionId);
  const fileKey = getPreviewFileKey(sessionId);
  const savedOpen = localStorage.getItem(openKey);
  const savedFile = localStorage.getItem(fileKey);
  setPreviewOpenRaw(savedOpen === 'true');
  setPreviewFileRaw(savedFile);
}, [sessionId]);
```

---

### Task 6: 实现持久化的 setPreviewOpen

**Files:**
- Modify: `src/components/layout/AppShell.tsx`

添加新的 `setPreviewOpen` 函数（替换原有的 React setState）：

```typescript
const setPreviewOpen = useCallback((open: boolean) => {
  setPreviewOpenRaw(open);
  if (sessionId) {
    localStorage.setItem(getPreviewOpenKey(sessionId), String(open));
  }
}, [sessionId]);
```

---

### Task 7: 修改 setPreviewFile 持久化逻辑

**Files:**
- Modify: `src/components/layout/AppShell.tsx:158-167`

将：
```typescript
const setPreviewFile = useCallback((path: string | null) => {
  setPreviewFileRaw(path);
  if (path) {
    localStorage.setItem('yione:preview-file', path);
    setPreviewOpen(true);
  } else {
    localStorage.removeItem('yione:preview-file');
    setPreviewOpen(false);
  }
}, []);
```

改为使用 session-specific key，并调用 `setPreviewOpen`（已持久化）：
```typescript
const setPreviewFile = useCallback((path: string | null) => {
  setPreviewFileRaw(path);
  if (path) {
    if (sessionId) {
      localStorage.setItem(getPreviewFileKey(sessionId), path);
    }
    setPreviewOpen(true);
  } else {
    if (sessionId) {
      localStorage.removeItem(getPreviewFileKey(sessionId));
    }
    setPreviewOpen(false);
  }
}, [sessionId, setPreviewOpen]);
```

---

### Task 8: 修改路由切换时的预览状态重置逻辑

**Files:**
- Modify: `src/components/layout/AppShell.tsx:169-175`

当前代码在路由切换时强制关闭预览：
```typescript
// Reset preview when navigating between pages/sessions
const [previewPathname, setPreviewPathname] = useState(pathname);
if (pathname !== previewPathname) {
  setPreviewPathname(pathname);
  setPreviewFileRaw(null);
  setPreviewOpen(false);
}
```

改为不再强制重置，因为 `sessionId` 变化的 useEffect（Task 5）会自动加载新 session 的状态。直接删除这段代码。

---

### Task 9: 清理旧的全局 localStorage key

**Files:**
- Modify: `src/components/layout/AppShell.tsx`

在组件首次挂载时清理旧的全局 key（避免旧数据干扰）：

在已有的 `useEffect` 中或新增一个：
```typescript
useEffect(() => {
  if (typeof window !== 'undefined') {
    localStorage.removeItem('yione:preview-file');
  }
}, []);
```

---

### Task 10: 运行 lint

**Files:**
- Run: `npm run lint`

检查 ESLint 错误并修复。

---

### Task 11: 运行 typecheck

**Files:**
- Run: `npm run typecheck`

检查 TypeScript 类型错误并修复。

---

### Task 12: 运行测试

**Files:**
- Run: `npm run test:unit`

确保单元测试通过。

---

### Task 13: 提交

```bash
git add src/components/layout/AppShell.tsx docs/plans/2026-05-09-session-preview-state-design.md docs/plans/2026-05-09-session-preview-state-plan.md
git commit -m "feat: persist preview panel open state per session

- Change preview state localStorage keys to session-specific
- previewOpen now persists to yione:preview-open:{sessionId}
- previewFile now persists to yione:preview-file:{sessionId}
- Remove global yione:preview-file key
- Remove forced reset on route change; sessionId change loads correct state"
```
