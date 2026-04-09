# Auth Required Empty State Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a centered login prompt page when the user is not logged in, completely replacing the chat area.

**Architecture:** New `AuthRequiredState` component renders a centered icon + title + login button. Both chat pages (`/chat` and `/chat/[id]`) call `useUserInfo()` and return `AuthRequiredState` when `userInfo === null && !loading`.

**Tech Stack:** React, Next.js, existing `useUserInfo` hook, existing Electron auth IPC.

---

### Task 1: Create AuthRequiredState Component

**Files:**
- Create: `src/components/chat/AuthRequiredState.tsx`

- [ ] **Step 1: Write the component**

```tsx
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { UserCircle, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';

interface AuthRequiredStateProps {
  onLoginSuccess: () => void;
}

export function AuthRequiredState({ onLoginSuccess }: AuthRequiredStateProps) {
  const { t } = useTranslation();
  const [loggingIn, setLoggingIn] = useState(false);

  const handleLogin = async () => {
    setLoggingIn(true);
    try {
      await window.electronAPI?.auth?.login?.();
      onLoginSuccess();
    } catch {
      // Login failed or cancelled — stay on this screen
    } finally {
      setLoggingIn(false);
    }
  };

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-sm text-center space-y-4">
        <div className="flex justify-center text-muted-foreground">
          <UserCircle size={48} weight="thin" />
        </div>
        <h3 className="text-sm font-medium">{t('auth.loginRequired')}</h3>
        <Button size="sm" onClick={handleLogin} disabled={loggingIn}>
          {loggingIn ? (
            <><SpinnerGap size={14} className="animate-spin" /> {t('auth.loggingIn')}</>
          ) : (
            t('auth.login')
          )}
        </Button>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Verify the file compiles**

Run: `npm run typecheck 2>&1 | head -20`
Expected: No errors related to `AuthRequiredState.tsx`. (Other pre-existing errors are out of scope.)

- [ ] **Step 3: Commit**

```bash
git add src/components/chat/AuthRequiredState.tsx
git commit -m "feat: add AuthRequiredState component for login gating"
```

---

### Task 2: Add Auth Gate to NewChatPage (`/chat`)

**Files:**
- Modify: `src/app/chat/page.tsx`

- [ ] **Step 1: Add imports and useUserInfo call**

Add these imports at the top of the file (after the existing imports, following import order conventions):

```tsx
import { useUserInfo } from '@/hooks/useUserInfo';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';
```

Inside the `NewChatPage` function, add after line 34 (`const { t } = useTranslation();`):

```tsx
const { userInfo, loading: authLoading, refresh: refreshAuth } = useUserInfo();
```

- [ ] **Step 2: Add early return for unauthenticated state**

After the `useUserInfo` call and before the existing return statement, add this early return:

```tsx
if (!authLoading && !userInfo) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <AuthRequiredState onLoginSuccess={refreshAuth} />
    </div>
  );
}
```

This goes right after the `refreshAuth` line (around line 36 after the insertion), before all the existing hooks and effects. This ensures the component short-circuits before any chat logic runs when the user is not logged in.

Note: The existing hooks (useState, useEffect, etc.) above this return will still execute on first render. Since `authLoading` starts as `true`, the first render will skip this return and run hooks. Once auth loading completes and `userInfo` is null, the component re-renders and returns early. This is fine because React hooks must be called unconditionally — the early return must come after all hooks. Place it **after the last hook** and **before the existing return**.

Correct placement: Insert the `useUserInfo` hook right after the other hooks (after line 79, after `const [context1m, setContext1m] = useState(false);`), and place the early return right after it, before the first `useEffect`.

- [ ] **Step 3: Verify the change compiles**

Run: `npm run typecheck 2>&1 | head -20`
Expected: No new errors.

- [ ] **Step 4: Commit**

```bash
git add src/app/chat/page.tsx
git commit -m "feat: gate /chat page behind auth check"
```

---

### Task 3: Add Auth Gate to ChatSessionPage (`/chat/[id]`)

**Files:**
- Modify: `src/app/chat/[id]/page.tsx`

- [ ] **Step 1: Add imports and useUserInfo call**

Add these imports (following existing import order):

```tsx
import { useUserInfo } from '@/hooks/useUserInfo';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';
```

Inside the `ChatSessionPage` function, after the existing hooks (after line 26, `const { t } = useTranslation();`), add:

```tsx
const { userInfo, loading: authLoading, refresh: refreshAuth } = useUserInfo();
```

- [ ] **Step 2: Add early return for unauthenticated state**

Insert after all hooks (before the first `useEffect` at line 29), add:

```tsx
if (!authLoading && !userInfo) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <AuthRequiredState onLoginSuccess={refreshAuth} />
    </div>
  );
}
```

- [ ] **Step 3: Verify the change compiles**

Run: `npm run typecheck 2>&1 | head -20`
Expected: No new errors.

- [ ] **Step 4: Commit**

```bash
git add src/app/chat/[id]/page.tsx
git commit -m "feat: gate /chat/[id] page behind auth check"
```

---

### Task 4: Verify and Clean Up

- [ ] **Step 1: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (no new errors introduced).

- [ ] **Step 2: Run lint**

Run: `npm run lint 2>&1 | tail -20`
Expected: No new warnings/errors related to changed files.

- [ ] **Step 3: Run unit tests**

Run: `npm run test:unit`
Expected: All existing tests pass.

- [ ] **Step 4: Manual smoke test (requires dev server)**

1. Run `npm run dev`
2. With no user logged in (or clear auth tokens), open `http://localhost:3000/chat`
3. Verify: centered page with UserCircle icon, "Login required" text, and "Login" button
4. Verify: no MessageInput, no MessageList visible
5. Click "Login" button → verify OAuth window opens
6. After login, verify: chat interface appears automatically
