# Session Todo Panel — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Clean up deprecated `activeForm` references from SDK TodoWrite integration, then add a collapsible Todo List panel below the FileTree in ChatFilePanel that reactively updates when AI calls TodoWrite.

**Architecture:** The existing SSE pipeline (TodoWrite → `stream-handlers.ts` → `syncSdkTasks()` → SQLite → `tasks-updated` event) is fully reused. A new `SessionTodoPanel` component fetches SDK-sourced tasks and renders them with distinct visual states. It lives inside `ChatFilePanel` below `FileTree`.

**Tech Stack:** React 19, Tailwind CSS, Radix Collapsible, `@/components/ui/icon`, existing i18n system, `@/hooks/usePanel` for sessionId.

---

### Task 1: Clean up `activeForm` from `stream-handlers.ts`

**Files:**
- Modify: `src/lib/agent-client/stream-handlers.ts:28,56,72,100`

**Step 1: Update `assistantHandler` signature and inner type**

In `stream-handlers.ts`, line 28, change the Map type:

```typescript
// Before (line 28):
pendingTodoWrites: Map<string, Array<{ content: string; status: string; activeForm?: string }>>,

// After:
pendingTodoWrites: Map<string, Array<{ content: string; status: string }>>,
```

Line 56, change the cast type:

```typescript
// Before (line 56):
todos?: Array<{ content: string; status: string; activeForm?: string }>;

// After:
todos?: Array<{ content: string; status: string }>;
```

**Step 2: Update `toolResultHandler` signature and payload**

Line 72, change the Map type:

```typescript
// Before (line 72):
pendingTodoWrites: Map<string, Array<{ content: string; status: string; activeForm?: string }>>,

// After:
pendingTodoWrites: Map<string, Array<{ content: string; status: string }>>,
```

Lines 96-100, remove `activeForm` from the mapped payload:

```typescript
// Before (lines 96-101):
todos: todos.map((t, i) => ({
  id: String(i),
  content: t.content,
  status: t.status,
  activeForm: t.activeForm || '',
})),

// After:
todos: todos.map((t, i) => ({
  id: String(i),
  content: t.content,
  status: t.status,
})),
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: May still error on other files (agent-client.ts, tasks.ts, route.ts). That's OK, we fix those next.

---

### Task 2: Clean up `activeForm` from `agent-client.ts`

**Files:**
- Modify: `src/lib/agent-client.ts:389`

**Step 1: Update Map type**

```typescript
// Before (line 389):
const pendingTodoWrites = new Map<string, Array<{ content: string; status: string; activeForm?: string }>>();

// After:
const pendingTodoWrites = new Map<string, Array<{ content: string; status: string }>>();
```

---

### Task 3: Clean up `activeForm` from `db/tasks.ts`

**Files:**
- Modify: `src/lib/db/tasks.ts:52,77`

**Step 1: Update `syncSdkTasks` parameter type and INSERT**

Line 52:

```typescript
// Before:
todos: Array<{ id: string; content: string; status: string; activeForm?: string }>

// After:
todos: Array<{ id: string; content: string; status: string }>
```

Line 77:

```typescript
// Before:
insert.run(taskId, sessionId, todo.content, mapStatus(todo.status), todo.activeForm || null, 'sdk', i, now, now);

// After:
insert.run(taskId, sessionId, todo.content, mapStatus(todo.status), null, 'sdk', i, now, now);
```

---

### Task 4: Clean up `activeForm` from API route

**Files:**
- Modify: `src/app/api/tasks/route.ts:51`

**Step 1: Update PUT handler body type**

```typescript
// Before (line 51):
const body: { session_id: string; todos: Array<{ id: string; content: string; status: string; activeForm?: string }> } = await request.json();

// After:
const body: { session_id: string; todos: Array<{ id: string; content: string; status: string }> } = await request.json();
```

---

### Task 5: Run typecheck + unit tests to verify cleanup

**Step 1: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (no `activeForm` errors)

**Step 2: Run unit tests**

Run: `npm run test:unit`
Expected: PASS

**Step 3: Commit cleanup**

```bash
git add src/lib/agent-client/stream-handlers.ts src/lib/agent-client.ts src/lib/db/tasks.ts src/app/api/tasks/route.ts
git commit -m "refactor: remove deprecated activeForm from TodoWrite pipeline"
```

---

### Task 6: Add i18n keys

**Files:**
- Modify: `src/i18n/en.ts:388-389`
- Modify: `src/i18n/zh.ts:384-385`

**Step 1: Add keys to `en.ts`**

Replace the existing task list section:

```typescript
  // ── Task list ───────────────────────────────────────────────
  'tasks.loading': 'Loading tasks...',
  'tasks.noTasks': 'No tasks yet',
  'todos.title': 'Todos',
```

**Step 2: Add keys to `zh.ts`**

```typescript
  // ── Task list ───────────────────────────────────────────────
  'tasks.loading': '加载任务中...',
  'tasks.noTasks': '暂无任务',
  'todos.title': '任务列表',
```

---

### Task 7: Create `SessionTodoPanel` component

**Files:**
- Create: `src/components/chat/SessionTodoPanel.tsx`

**Step 1: Write the component**

```tsx
'use client';

import { useState, useEffect, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { CaretDown } from '@/components/ui/icon';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import type { TaskItem } from '@/types';

const COLLAPSED_KEY = 'yione:todo-panel-collapsed';
const MAX_CONTENT_HEIGHT = 240;

export function SessionTodoPanel() {
  const { sessionId } = usePanel();
  const { t } = useTranslation();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
  });

  const fetchTasks = useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await fetch(`/api/tasks?session_id=${encodeURIComponent(sessionId)}`);
      if (res.ok) {
        const data = await res.json();
        const sdkTasks = (data.tasks || []).filter((t: TaskItem) => t.source === 'sdk');
        setTasks(sdkTasks);
      }
    } catch { /* silently fail */ }
  }, [sessionId]);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  useEffect(() => {
    const handler = () => { fetchTasks(); };
    window.addEventListener('tasks-updated', handler);
    return () => window.removeEventListener('tasks-updated', handler);
  }, [fetchTasks]);

  const toggleCollapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(COLLAPSED_KEY, String(next)); } catch { /* ignore */ }
  };

  if (tasks.length === 0) return null;

  const completedCount = tasks.filter(t => t.status === 'completed').length;
  const totalCount = tasks.length;

  return (
    <div className="flex flex-col border-t border-border/40 shrink-0">
      <button
        type="button"
        onClick={toggleCollapse}
        className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors select-none"
      >
        <CaretDown
          size={12}
          weight="fill"
          className={cn(
            'shrink-0 transition-transform duration-200',
            collapsed && '-rotate-90'
          )}
        />
        <span className="truncate">{t('todos.title')}</span>
        <span className="ml-auto tabular-nums">{completedCount}/{totalCount}</span>
      </button>
      {!collapsed && (
        <div
          className="flex flex-col gap-px px-2 pb-2 overflow-y-auto"
          style={{ maxHeight: MAX_CONTENT_HEIGHT }}
        >
          {tasks.map(task => (
            <TodoItem key={task.id} task={task} />
          ))}
        </div>
      )}
    </div>
  );
}

function TodoItem({ task }: { task: TaskItem }) {
  const isCompleted = task.status === 'completed';
  const isCancelled = task.status === 'cancelled';
  const isInProgress = task.status === 'in_progress';

  return (
    <div
      className={cn(
        'flex items-center gap-2 px-1.5 py-1 rounded text-xs select-none',
        (isCompleted || isCancelled) && 'text-muted-foreground',
      )}
    >
      <span className="shrink-0 w-3.5 flex items-center justify-center">
        {isCompleted && (
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.5" className="text-muted-foreground" />
            <path d="M4 7l2 2 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {isInProgress && (
          <span className="block h-2 w-2 rounded-full bg-foreground animate-pulse" />
        )}
        {!isCompleted && !isCancelled && !isInProgress && (
          <span className="block h-2 w-2 rounded-full border border-muted-foreground/50" />
        )}
        {isCancelled && (
          <span className="block h-2 w-2 rounded-full border border-muted-foreground/30 line-through" />
        )}
      </span>
      <span
        className={cn(
          'truncate',
          isInProgress && 'font-medium text-foreground',
          (isCompleted || isCancelled) && 'line-through',
        )}
      >
        {task.title}
      </span>
    </div>
  );
}
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

---

### Task 8: Integrate `SessionTodoPanel` into `ChatFilePanel`

**Files:**
- Modify: `src/components/chat/ChatFilePanel.tsx`

**Step 1: Import and render `SessionTodoPanel`**

Add import at top:

```typescript
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
```

Modify the inner div (lines 74-81) to include `SessionTodoPanel` below `FileTree`:

```tsx
// Before:
<div className="flex h-full flex-1 flex-col bg-background overflow-hidden border-l border-border/40">
  <FileTree
    workingDirectory={workingDirectory}
    workspaceDirectory={workspaceDirectory}
    onFileSelect={handleFileSelect}
    onFileAdd={handleFileAdd}
  />
</div>

// After:
<div className="flex h-full flex-1 flex-col bg-background overflow-hidden border-l border-border/40">
  <div className="flex-1 min-h-0 overflow-hidden">
    <FileTree
      workingDirectory={workingDirectory}
      workspaceDirectory={workspaceDirectory}
      onFileSelect={handleFileSelect}
      onFileAdd={handleFileAdd}
    />
  </div>
  <SessionTodoPanel />
</div>
```

Note: `FileTree` is wrapped in a `flex-1 min-h-0` container so it takes remaining space and allows `SessionTodoPanel` to sit below it.

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/chat/SessionTodoPanel.tsx src/components/chat/ChatFilePanel.tsx src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add SessionTodoPanel below FileTree in ChatFilePanel"
```

---

### Task 9: Run full verification

**Step 1: Lint**

Run: `npm run lint`
Expected: PASS

**Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Unit tests**

Run: `npm run test:unit`
Expected: PASS

**Step 4: Color lint (if changing colors)**

Run: `npm run lint:colors`
Expected: PASS (no raw colors added)
