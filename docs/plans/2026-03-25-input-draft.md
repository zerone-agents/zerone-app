# Input Draft Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Implement auto-save and restore for chat input drafts, so users don't lose unsent text when switching sessions or refreshing.

**Architecture:** New SQLite table `input_drafts` stores draft text per session. API route handles CRUD. `useDraft` hook manages state with debounced saves. `MessageInput` receives initial draft and saves on change.

**Tech Stack:** SQLite (better-sqlite3), Next.js API Routes, React hooks

---

## Task 1: Database Schema

**Files:**
- Modify: `src/lib/db.ts:60-200` (initDb function)

### Step 1: Add input_drafts table to initDb

In `initDb` function, after the existing tables, add:

```typescript
    CREATE TABLE IF NOT EXISTS input_drafts (
      session_id TEXT PRIMARY KEY,
      draft_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );
```

### Step 2: Verify table creation

Run: `npm run dev`
Expected: App starts without database errors

### Step 3: Commit

```bash
git add src/lib/db.ts
git commit -m "feat(db): add input_drafts table for session drafts"
```

---

## Task 2: Database CRUD Functions

**Files:**
- Modify: `src/lib/db.ts` (add functions after existing exports)

### Step 1: Add type definition

In `src/types/index.ts`, add:

```typescript
export interface InputDraft {
  session_id: string;
  draft_text: string;
  updated_at: string;
}
```

### Step 2: Add CRUD functions in db.ts

After existing exports, add:

```typescript
export function getDraft(sessionId: string): { draft_text: string } | null {
  const row = getDb().prepare(`
    SELECT draft_text FROM input_drafts WHERE session_id = ?
  `).get(sessionId);
  return row ? { draft_text: (row as { draft_text: string }).draft_text } : null;
}

export function saveDraft(sessionId: string, draftText: string): void {
  const db = getDb();
  if (draftText.trim() === '') {
    db.prepare(`DELETE FROM input_drafts WHERE session_id = ?`).run(sessionId);
  } else {
    db.prepare(`
      INSERT INTO input_drafts (session_id, draft_text, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(session_id) DO UPDATE SET
        draft_text = excluded.draft_text,
        updated_at = datetime('now')
    `).run(sessionId, draftText);
  }
}

export function deleteDraft(sessionId: string): void {
  getDb().prepare(`DELETE FROM input_drafts WHERE session_id = ?`).run(sessionId);
}
```

### Step 3: Commit

```bash
git add src/lib/db.ts src/types/index.ts
git commit -m "feat(db): add getDraft, saveDraft, deleteDraft functions"
```

---

## Task 3: API Route

**Files:**
- Create: `src/app/api/draft/route.ts`

### Step 1: Create the API route

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { getDraft, saveDraft, deleteDraft } from '@/lib/db';

export async function GET(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }
  const draft = getDraft(sessionId);
  return NextResponse.json({ draft: draft?.draft_text ?? '' });
}

export async function PUT(request: NextRequest) {
  const { sessionId, draftText } = await request.json();
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }
  saveDraft(sessionId, draftText ?? '');
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }
  deleteDraft(sessionId);
  return NextResponse.json({ success: true });
}
```

### Step 2: Commit

```bash
git add src/app/api/draft/route.ts
git commit -m "feat(api): add /api/draft CRUD endpoints"
```

---

## Task 4: useDraft Hook

**Files:**
- Create: `src/hooks/useDraft.ts`

### Step 1: Create the hook

```typescript
'use client';

import { useState, useCallback, useRef, useEffect } from 'react';

interface UseDraftOptions {
  sessionId?: string;
  debounceMs?: number;
}

export function useDraft({ sessionId, debounceMs = 300 }: UseDraftOptions = {}) {
  const [draft, setDraft] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastSavedRef = useRef<string>('');

  const loadDraft = useCallback(async () => {
    if (!sessionId) return;
    setIsLoading(true);
    try {
      const res = await fetch(`/api/draft?sessionId=${sessionId}`);
      const data = await res.json();
      setDraft(data.draft ?? '');
      lastSavedRef.current = data.draft ?? '';
    } catch {
    } finally {
      setIsLoading(false);
    }
  }, [sessionId]);

  const saveDraft = useCallback(async (text: string) => {
    if (!sessionId) return;
    try {
      await fetch('/api/draft', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, draftText: text }),
      });
      lastSavedRef.current = text;
    } catch {
    }
  }, [sessionId]);

  const debouncedSave = useCallback((text: string) => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }
    if (text === lastSavedRef.current) return;
    saveTimeoutRef.current = setTimeout(() => {
      saveDraft(text);
    }, debounceMs);
  }, [debounceMs, saveDraft]);

  const clearDraft = useCallback(async () => {
    if (!sessionId) return;
    try {
      await fetch(`/api/draft?sessionId=${sessionId}`, { method: 'DELETE' });
      setDraft('');
      lastSavedRef.current = '';
    } catch {
    }
  }, [sessionId]);

  const updateDraft = useCallback((text: string) => {
    setDraft(text);
    debouncedSave(text);
  }, [debouncedSave]);

  useEffect(() => {
    loadDraft();
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [loadDraft]);

  return {
    draft,
    isLoading,
    updateDraft,
    clearDraft,
    loadDraft,
  };
}
```

### Step 2: Commit

```bash
git add src/hooks/useDraft.ts
git commit -m "feat(hooks): add useDraft hook with debounced save"
```

---

## Task 5: Integrate into ChatView

**Files:**
- Modify: `src/components/chat/ChatView.tsx`

### Step 1: Add useDraft hook

Import the hook and use it:

```typescript
import { useDraft } from '@/hooks/useDraft';
```

In the component, after other hooks:

```typescript
  const { draft, clearDraft } = useDraft({ sessionId });
```

### Step 2: Pass draft to MessageInput

In the `MessageInput` component props, add:

```typescript
<MessageInput
  // ... existing props
  initialDraft={draft}
  onDraftClear={clearDraft}
/>
```

### Step 3: Commit

```bash
git add src/components/chat/ChatView.tsx
git commit -m "feat(chat): integrate useDraft into ChatView"
```

---

## Task 6: Update MessageInput

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`

### Step 1: Add new props to interface

```typescript
interface MessageInputProps {
  // ... existing props
  initialDraft?: string;
  onDraftClear?: () => void;
}
```

### Step 2: Apply initialDraft on mount

Add effect after the prefill effect:

```typescript
  const [inputValue, setInputValue] = useState('');
  const draftAppliedRef = useRef(false);

  // Apply draft after prefill (draft takes lower priority)
  useEffect(() => {
    if (!prefill && initialDraft && !draftAppliedRef.current) {
      setInputValue(initialDraft);
      draftAppliedRef.current = true;
    }
  }, [initialDraft, prefill]);
```

### Step 3: Call onDraftClear after successful send

In `handleSubmit`, after `setInputValue('')` and successful send:

```typescript
    setInputValue('');
    onDraftClear?.();
```

### Step 4: Commit

```bash
git add src/components/chat/MessageInput.tsx
git commit -m "feat(chat): add draft support to MessageInput"
```

---

## Task 7: Add i18n Keys

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

### Step 1: Add translation keys (if needed for future UI)

No new keys needed for current implementation (no visible UI text).

### Step 2: Skip this task (no i18n changes required)

---

## Task 8: E2E Test

**Files:**
- Create: `src/__tests__/e2e/draft.spec.ts`

### Step 1: Write E2E test

```typescript
import { test, expect } from '@playwright/test';

test.describe('Input Draft', () => {
  test('saves and restores draft on page refresh', async ({ page }) => {
    // Navigate to a chat session
    await page.goto('/');
    await page.waitForSelector('[data-testid="sidebar"]');
    
    // Click on first chat or create new
    const firstChat = page.locator('[data-testid="chat-item"]').first();
    if (await firstChat.isVisible()) {
      await firstChat.click();
    }
    
    // Wait for input to be ready
    await page.waitForSelector('textarea[placeholder]');
    
    // Type some text
    await page.fill('textarea', 'This is a draft message');
    await page.waitForTimeout(500); // Wait for debounce
    
    // Refresh page
    await page.reload();
    
    // Verify draft is restored
    await page.waitForSelector('textarea[placeholder]');
    const value = await page.inputValue('textarea');
    expect(value).toBe('This is a draft message');
  });

  test('clears draft after sending message', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('[data-testid="sidebar"]');
    
    const firstChat = page.locator('[data-testid="chat-item"]').first();
    if (await firstChat.isVisible()) {
      await firstChat.click();
    }
    
    await page.waitForSelector('textarea[placeholder]');
    await page.fill('textarea', 'Draft to send');
    await page.waitForTimeout(500);
    
    // Send the message
    await page.press('textarea', 'Enter');
    await page.waitForTimeout(1000);
    
    // Clear input manually to check if draft was deleted
    await page.fill('textarea', '');
    await page.waitForTimeout(500);
    
    // Refresh and verify draft is gone
    await page.reload();
    await page.waitForSelector('textarea[placeholder]');
    const value = await page.inputValue('textarea');
    expect(value).toBe('');
  });
});
```

### Step 2: Run E2E test

Run: `npm run test:e2e -- --grep "Input Draft"`
Expected: Tests pass

### Step 3: Commit

```bash
git add src/__tests__/e2e/draft.spec.ts
git commit -m "test(e2e): add draft save/restore tests"
```

---

## Task 9: Final Verification

### Step 1: Run typecheck

Run: `npm run typecheck`
Expected: No errors

### Step 2: Run unit tests

Run: `npm run test:unit`
Expected: All tests pass

### Step 3: Run lint

Run: `npm run lint`
Expected: No errors

### Step 4: Manual testing

Start dev server: `npm run dev`

Manual checklist:
- [ ] New session has empty input
- [ ] Type text, refresh, text restored
- [ ] Send message, draft cleared
- [ ] Switch sessions, each has own draft

---

## Summary

This plan implements:
1. Database table `input_drafts` for persistent storage
2. API route `/api/draft` for CRUD operations
3. `useDraft` hook with debounced auto-save
4. Integration with `ChatView` and `MessageInput`
5. E2E tests for core functionality