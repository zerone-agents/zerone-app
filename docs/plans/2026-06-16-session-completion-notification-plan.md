# Session Completion Notification Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a notification (in-app banner + native OS notification) when a non-active chat session finishes, reusing the existing permission-request notification flow.

**Architecture:** Extend `NotificationItem.type` to include `'completed'`, handle the already-emitted `stream-session-event` of type `completed` in `useSessionNotifications.ts`, render it in `SessionNotification.tsx` with a light-green success style, and add i18n labels.

**Tech Stack:** React, TypeScript, Tailwind CSS with semantic status colors, custom `stream-session-event`, Electron native notification API.

---

### Task 1: Extend notification queue type

**Files:**
- Modify: `src/lib/notification-queue.ts:3`

**Step 1: Add `'completed'` to the union**

```typescript
export type NotificationItem = {
  id: string;
  type: 'permission' | 'question' | 'completed';
  sessionId: string;
  sessionTitle: string;
  projectName: string;
  summary: string;
  timestamp: number;
};
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (no consumers yet)

**Step 3: Commit**

```bash
git add src/lib/notification-queue.ts
git commit -m "refactor(notification): add completed notification type"
```

---

### Task 2: Add completed event handler

**Files:**
- Modify: `src/hooks/useSessionNotifications.ts`

**Step 1: Handle `detail.type === 'completed'`**

Insert after the existing `if (detail.type === 'user-question') { ... }` block and before the listener registration:

```typescript
      if (detail.type === 'completed') {
        const isActiveSession = sessionId === activeSessionIdRef.current;
        if (isActiveSession) return;

        const completedLabel = tRef.current('notification.completed');
        const item: NotificationItem = {
          id: `completed-${sessionId}`,
          type: 'completed',
          sessionId,
          sessionTitle: '',
          projectName: '',
          summary: completedLabel,
          timestamp: Date.now(),
        };

        enqueueNotification(item);
        syncCurrent();

        fetchSessionMeta(sessionId).then(({ title, projectName }) => {
          if (getCurrent()?.id === item.id) {
            getCurrent()!.sessionTitle = title;
            getCurrent()!.projectName = projectName;
            syncCurrent();
          }

          if (document.hasFocus()) return;

          if (api?.notification?.show) {
            api.notification.show({
              title: `${completedLabel} · ${projectName || tRef.current('chatList.noProject')}${title ? ` - ${title}` : ''}`,
              body: completedLabel,
              sessionId,
            });
          }
        });
      }
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/hooks/useSessionNotifications.ts
git commit -m "feat(notifications): handle completed session events"
```

---

### Task 3: Add i18n labels

**Files:**
- Modify: `src/i18n/en.ts:1036`
- Modify: `src/i18n/zh.ts:1032`

**Step 1: Add English label**

In `src/i18n/en.ts`, after `'notification.userQuestion': 'User Question',`:

```typescript
  'notification.completed': 'Session completed',
```

**Step 2: Add Chinese label**

In `src/i18n/zh.ts`, after `'notification.userQuestion': '用户提问',`:

```typescript
  'notification.completed': '会话已完成',
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "i18n: add completed notification label"
```

---

### Task 4: Render completed notification

**Files:**
- Modify: `src/components/layout/SessionNotification.tsx`

**Step 1: Import success icon**

Change the icon import from:

```typescript
import { ArrowRight, WarningCircle, ChatCircleDots } from '@/components/ui/icon';
```

To:

```typescript
import { ArrowRight, WarningCircle, ChatCircleDots, CheckCircle } from '@/components/ui/icon';
```

**Step 2: Update type derivation and colors**

Replace:

```typescript
  const isPermission = notification.type === 'permission';
  const Icon = isPermission ? WarningCircle : ChatCircleDots;
  const typeLabel = isPermission ? t('notification.permissionRequest') : t('notification.userQuestion');
```

With:

```typescript
  const isPermission = notification.type === 'permission';
  const isCompleted = notification.type === 'completed';
  const Icon = isPermission ? WarningCircle : isCompleted ? CheckCircle : ChatCircleDots;
  const typeLabel = isPermission
    ? t('notification.permissionRequest')
    : isCompleted
      ? t('notification.completed')
      : t('notification.userQuestion');
```

**Step 3: Apply light-green styling when completed**

Update the inner container className to use conditional colors:

```typescript
        className={cn(
          'flex items-center gap-2 rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm text-sm',
          isCompleted
            ? 'border-l-2 border-l-status-success border-status-success/30 bg-status-success/10 text-foreground'
            : 'border-l-2 border-l-primary border-primary/30 bg-primary/10 text-foreground',
        )}
```

Also add green icon color:

```typescript
        <Icon size={16} className={cn('shrink-0 mt-0.5', isCompleted && 'text-status-success-foreground')} />
```

**Step 4: Run lint and typecheck**

Run: `npm run lint`
Run: `npm run typecheck`
Expected: PASS for both

**Step 5: Commit**

```bash
git add src/components/layout/SessionNotification.tsx
git commit -m "feat(notification): render completed session banner in light green"
```

---

### Task 5: Manual verification

**Prerequisites:** Dev server running (`npm run dev`).

**Step 1:** Open two chat sessions.

**Step 2:** Start a stream in Session A, then switch focus to Session B.

**Step 3:** Wait for Session A to complete.

**Expected:**
- A light-green banner drops down in Session B with label "会话已完成" / "Session completed".
- If the Yi-One window is not focused, a native OS notification appears.
- Clicking the banner navigates to Session A.

**Step 4:** Repeat with the window focused.

**Expected:** No native OS notification, but the in-app banner still appears.

**Step 5:** Repeat while staying in the active session.

**Expected:** No banner and no native notification.

---

### Task 6: Final checks and wrap-up

**Step 1: Run full verification**

Run:
```bash
npm run lint
npm run typecheck
```

Expected: Both PASS. Lint errors, if any, must not be in modified files.

**Step 2: Final commit if any fixes**

If lint/typecheck required fixes:

```bash
git add <files>
git commit -m "fix(notification): address lint/typecheck issues"
```

**Done.**
