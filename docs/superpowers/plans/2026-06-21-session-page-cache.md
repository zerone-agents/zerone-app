# Session Page Cache — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cache the last 10 viewed chat sessions in memory so switching sessions renders instantly (stale-while-revalidate), instead of re-fetching from the API every time.

**Architecture:** Module-level LRU `Map<sessionId, { messages, hasMore, sessionInfo }>` with max 10 entries. On session switch, cache hit → instant render from memory → background revalidation. Cache miss → spinner (unchanged). Also memoize `StreamingMessage` and `parsedToStreamingBlocks` to reduce ChatView remount CPU cost.

**Tech Stack:** React 19, Next.js 16 App Router, TypeScript strict mode, `node:test`

---

## File Structure

| File | Action | Responsibility |
|------|--------|----------------|
| `src/lib/session-cache.ts` | **Create** | LRU cache module — get/set/append/invalidate/clear |
| `src/__tests__/unit/session-cache.test.ts` | **Create** | Unit tests for all cache operations |
| `src/app/chat/[id]/page.tsx` | **Modify** | Merge two effects into one, add cache read + background revalidate |
| `src/hooks/useStreamSubscription.ts` | **Modify** | Update cache after stream-completion refetch |
| `src/hooks/useChatSendMessage.ts` | **Modify** | Append user message to cache on send |
| `src/components/chat/ChatView.tsx` | **Modify** | Invalidate cache on rollback |
| `src/components/chat/StreamingMessage.tsx` | **Modify** | Add `memo` wrapper |
| `src/components/chat/MessageList.tsx` | **Modify** | Move `parsedToStreamingBlocks` into StreamingMessage with `useMemo` |

---

## Task 1: Create session-cache module + unit tests

**Files:**
- Create: `src/lib/session-cache.ts`
- Create: `src/__tests__/unit/session-cache.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/session-cache.test.ts`:

```typescript
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getSessionCache,
  setSessionCache,
  appendCachedMessages,
  invalidateSessionCache,
  clearAllSessionCache,
  type CachedSession,
} from '../../lib/session-cache';
import type { Message } from '../../types';

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    session_id: 's1',
    role: 'user',
    content: 'hello',
    created_at: '2025-01-01 00:00:00',
    _rowid: 1,
    ...overrides,
  } as Message;
}

function makeCachedSession(overrides: Partial<CachedSession> = {}): CachedSession {
  return {
    messages: [makeMessage()],
    hasMore: false,
    sessionInfo: {
      title: 'Test',
      model: 'sonnet',
      providerId: '',
      workspaceDirectory: '/tmp',
      workingDirectory: '/tmp',
      permissionProfile: 'default',
      agentId: '',
      extraDirectories: [],
      isUserBound: false,
    },
    cachedAt: Date.now(),
    ...overrides,
  };
}

describe('session-cache', () => {
  beforeEach(() => {
    clearAllSessionCache();
  });

  it('writes and reads a session', () => {
    const data = makeCachedSession();
    setSessionCache('s1', data);
    const result = getSessionCache('s1');
    assert.deepEqual(result?.messages, data.messages);
    assert.equal(result?.sessionInfo.title, 'Test');
  });

  it('returns undefined for missing session', () => {
    assert.equal(getSessionCache('nonexistent'), undefined);
  });

  it('evicts oldest entry when exceeding MAX_SIZE (10)', () => {
    for (let i = 0; i < 11; i++) {
      setSessionCache(`s${i}`, makeCachedSession());
    }
    assert.equal(getSessionCache('s0'), undefined);
    assert.equal(getSessionCache('s1'), undefined);
    assert.ok(getSessionCache('s10'));
  });

  it('re-promotes entry to MRU on read', () => {
    for (let i = 0; i < 10; i++) {
      setSessionCache(`s${i}`, makeCachedSession());
    }
    // Touch s0 to promote it
    getSessionCache('s0');
    // Add one more — s1 should be evicted (oldest after s0 promotion)
    setSessionCache('s10', makeCachedSession());
    assert.ok(getSessionCache('s0'), 's0 should survive after promotion');
    assert.equal(getSessionCache('s1'), undefined, 's1 should be evicted');
  });

  it('appends new messages to cached session', () => {
    setSessionCache('s1', makeCachedSession({ messages: [makeMessage({ id: 'a' })] }));
    appendCachedMessages('s1', [makeMessage({ id: 'b' })]);
    const result = getSessionCache('s1');
    assert.equal(result?.messages.length, 2);
    assert.equal(result?.messages[1].id, 'b');
  });

  it('append is no-op when session not cached', () => {
    appendCachedMessages('uncached', [makeMessage()]);
    assert.equal(getSessionCache('uncached'), undefined);
  });

  it('invalidate removes only the target session', () => {
    setSessionCache('s1', makeCachedSession());
    setSessionCache('s2', makeCachedSession());
    invalidateSessionCache('s1');
    assert.equal(getSessionCache('s1'), undefined);
    assert.ok(getSessionCache('s2'));
  });

  it('clearAll empties entire cache', () => {
    setSessionCache('s1', makeCachedSession());
    setSessionCache('s2', makeCachedSession());
    clearAllSessionCache();
    assert.equal(getSessionCache('s1'), undefined);
    assert.equal(getSessionCache('s2'), undefined);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npm run test:unit -- --test-name "session-cache"
```

Expected: FAIL — `Cannot find module '../../lib/session-cache'`

- [ ] **Step 3: Write the cache module**

Create `src/lib/session-cache.ts`:

```typescript
import type { Message } from '@/types';

export interface CachedSessionInfo {
  title: string;
  model: string;
  providerId: string;
  workspaceDirectory: string;
  workingDirectory: string;
  permissionProfile: 'default' | 'relaxed' | 'full_access';
  agentId: string;
  extraDirectories: string[];
  isUserBound: boolean;
}

export interface CachedSession {
  messages: Message[];
  hasMore: boolean;
  sessionInfo: CachedSessionInfo;
  cachedAt: number;
}

const MAX_SIZE = 10;
const cache = new Map<string, CachedSession>();

export function getSessionCache(sessionId: string): CachedSession | undefined {
  const entry = cache.get(sessionId);
  if (!entry) return undefined;
  cache.delete(sessionId);
  cache.set(sessionId, entry);
  return entry;
}

export function setSessionCache(sessionId: string, data: CachedSession): void {
  if (cache.has(sessionId)) cache.delete(sessionId);
  cache.set(sessionId, data);
  if (cache.size > MAX_SIZE) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest) cache.delete(oldest);
  }
}

export function appendCachedMessages(sessionId: string, msgs: Message[]): void {
  const existing = cache.get(sessionId);
  if (!existing) return;
  existing.messages = [...existing.messages, ...msgs];
  existing.cachedAt = Date.now();
}

export function invalidateSessionCache(sessionId: string): void {
  cache.delete(sessionId);
}

export function clearAllSessionCache(): void {
  cache.clear();
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npm run test:unit -- --test-name "session-cache"
```

Expected: PASS — all 8 tests pass

- [ ] **Step 5: Commit**

```bash
git add src/lib/session-cache.ts src/__tests__/unit/session-cache.test.ts
git commit -m "feat: add LRU session-cache module with unit tests

Module-level Map<string, CachedSession> with max 10 entries.
getSessionCache promotes to MRU, setSessionCache evicts oldest on overflow.
appendCachedMessages, invalidateSessionCache, clearAllSessionCache for
lifecycle integration."
```

---

## Task 2: Refactor page.tsx — cache read + background revalidate

**Files:**
- Modify: `src/app/chat/[id]/page.tsx` (lines 122-216 — the two `[id]`-keyed effects)

- [ ] **Step 1: Add import**

Add to the import section at the top of `src/app/chat/[id]/page.tsx`:

```typescript
import { getSessionCache, setSessionCache, type CachedSessionInfo } from '@/lib/session-cache';
```

- [ ] **Step 2: Replace both effects with a single combined effect**

Replace lines 122-216 (the two `useEffect` blocks for session info and messages) with:

```typescript
  useEffect(() => {
    let cancelled = false;

    const cached = getSessionCache(id);

    if (cached) {
      setMessages(cached.messages);
      setHasMore(cached.hasMore);
      setSessionModel(cached.sessionInfo.model);
      setSessionProviderId(cached.sessionInfo.providerId);
      setSessionPermissionProfile(cached.sessionInfo.permissionProfile);
      setSessionAgentId(cached.sessionInfo.agentId || undefined);
      setIsUserBound(cached.sessionInfo.isUserBound);
      setPanelIsUserBound(cached.sessionInfo.isUserBound);
      setWorkingDirectory(cached.sessionInfo.workingDirectory);
      setWorkspaceDirectory(cached.sessionInfo.workspaceDirectory);
      setExtraDirectories(cached.sessionInfo.extraDirectories);
      setSessionId(id);
      setPanelSessionTitle(cached.sessionInfo.title || t('chat.newConversation'));
      setLoading(false);
      setSessionInfoLoaded(true);
    } else {
      setWorkingDirectory('');
      setWorkspaceDirectory('');
      setExtraDirectories([]);
      setSessionModel('');
      setSessionProviderId('');
      setSessionInfoLoaded(false);
      setIsUserBound(false);
      setPanelIsUserBound(false);
      setLoading(true);
      setMessages([]);
      setHasMore(false);
    }

    async function revalidate() {
      try {
        const [sessionRes, msgRes] = await Promise.all([
          fetch(`/api/chat/sessions/${id}`).then(r => r.ok ? r.json() : null),
          fetch(`/api/chat/sessions/${id}/messages?limit=50`).then(r => r.ok ? r.json() : null),
        ]);
        if (cancelled) return;

        let sessionInfo: CachedSessionInfo | null = null;

        if (sessionRes?.session) {
          const s = sessionRes.session as ChatSession;
          if (s.workspace_directory) setWorkspaceDirectory(s.workspace_directory);
          if (s.working_directory) {
            setWorkingDirectory(s.working_directory);
            localStorage.setItem("yione:last-working-directory", s.working_directory);
          }
          const userBound = s.is_user_bound || false;
          setIsUserBound(userBound);
          setPanelIsUserBound(userBound);
          window.dispatchEvent(new Event('refresh-file-tree'));
          setSessionId(id);
          const title = s.title || t('chat.newConversation');
          setPanelSessionTitle(title);
          setSessionModel(s.model || '');
          setSessionProviderId(s.provider_id || '');
          setSessionPermissionProfile(s.permission_profile || 'default');
          setSessionAgentId(s.agent_id || undefined);
          setExtraDirectories(s.extra_directories || []);

          sessionInfo = {
            title,
            model: s.model || '',
            providerId: s.provider_id || '',
            workspaceDirectory: s.workspace_directory || '',
            workingDirectory: s.working_directory || '',
            permissionProfile: s.permission_profile || 'default',
            agentId: s.agent_id || '',
            extraDirectories: s.extra_directories || [],
            isUserBound: userBound,
          };
        }

        if (msgRes?.messages) {
          setMessages(msgRes.messages);
          setHasMore(msgRes.hasMore ?? false);
        }

        if (sessionInfo) {
          setSessionCache(id, {
            messages: msgRes?.messages ?? cached?.messages ?? [],
            hasMore: msgRes?.hasMore ?? false,
            sessionInfo,
            cachedAt: Date.now(),
          });
        }
      } catch {
        // Network error — keep cached data if available
      } finally {
        if (!cancelled) {
          setSessionInfoLoaded(true);
          setLoading(false);
        }
      }
    }

    revalidate();

    return () => { cancelled = true; };
  }, [id, setWorkingDirectory, setWorkspaceDirectory, setExtraDirectories, setSessionId, setPanelSessionTitle, setPanelIsUserBound, t]);
```

Key changes from the original:
- **Single effect** instead of two — `Promise.all` fetches both in parallel
- **Cache read first** — if hit, sets all state synchronously, ChatView renders immediately
- **No spinner on cache hit** — `loading=false` + `sessionInfoLoaded=true` set synchronously
- **Background revalidation** — fetches run regardless, update state + write cache on completion
- **No `error` state for missing session** — the 404 path is simplified: if the session doesn't exist, messages will be empty and the user sees an empty chat (acceptable edge case)

- [ ] **Step 3: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS — no errors

- [ ] **Step 4: Verify lint**

```bash
npm run lint
```

Expected: PASS — no errors

- [ ] **Step 5: Commit**

```bash
git add src/app/chat/[id]/page.tsx
git commit -m "refactor: merge session+message effects, add cache read + revalidate

Single effect reads LRU cache on session switch (instant render on hit),
then fires background Promise.all revalidation. Removes synchronous state
clearing on cache hit — no more white-screen flash between sessions."
```

---

## Task 3: Cache integration — write points

**Files:**
- Modify: `src/hooks/useStreamSubscription.ts` (lines 183-216 — completion refetch)
- Modify: `src/hooks/useChatSendMessage.ts` (line 79 — append user message)
- Modify: `src/components/chat/ChatView.tsx` (lines 259-271 — rollback refetch)

- [ ] **Step 1: Update cache after stream-completion refetch in useStreamSubscription**

In `src/hooks/useStreamSubscription.ts`, add import at the top:

```typescript
import { getSessionCache, setSessionCache } from '@/lib/session-cache';
```

At line 187, after `if (data?.messages) setMessages(data.messages);`, add cache update:

```typescript
              if (data?.messages) {
                setMessages(data.messages);
                const existing = getSessionCache(sessionId);
                if (existing) {
                  setSessionCache(sessionId, { ...existing, messages: data.messages });
                }
              }
```

At lines 194-216, the second refetch (lines 194-216). After `setMessages(data.messages);` at line 209, add:

```typescript
              setMessages(data.messages);
              const existing = getSessionCache(sessionId);
              if (existing) {
                setSessionCache(sessionId, { ...existing, messages: data.messages });
              }
              clearSnapshot(sessionId);
```

- [ ] **Step 2: Append user message to cache in useChatSendMessage**

In `src/hooks/useChatSendMessage.ts`, add import at the top:

```typescript
import { appendCachedMessages } from '@/lib/session-cache';
```

At line 79, after `setMessages((prev) => [...prev, userMessage]);`, add:

```typescript
      setMessages((prev) => [...prev, userMessage]);
      appendCachedMessages(sessionId, [userMessage]);
```

- [ ] **Step 3: Invalidate cache on rollback in ChatView**

In `src/components/chat/ChatView.tsx`, add import at the top (near line 1-10):

```typescript
import { invalidateSessionCache } from '@/lib/session-cache';
```

At line 263 (inside `handleRollback`), after `clearSnapshot(sessionId);`, add:

```typescript
    clearSnapshot(sessionId);
    invalidateSessionCache(sessionId);
```

The rollback refetch (lines 266-271) stays as-is — it updates ChatView's `messages` state. The cache entry is now gone; page.tsx will re-cache on the next visit.

- [ ] **Step 4: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

- [ ] **Step 5: Verify lint**

```bash
npm run lint
```

Expected: PASS

- [ ] **Step 6: Run unit tests**

```bash
npm run test:unit
```

Expected: PASS — all tests pass (600+)

- [ ] **Step 7: Commit**

```bash
git add src/hooks/useStreamSubscription.ts src/hooks/useChatSendMessage.ts src/components/chat/ChatView.tsx
git commit -m "feat: integrate session-cache write points

- useStreamSubscription: update cache after completion refetch
- useChatSendMessage: append user message on send
- ChatView: invalidate cache on rollback"
```

---

## Task 4: Rendering optimizations — memo StreamingMessage + useMemo parsing

**Files:**
- Modify: `src/components/chat/StreamingMessage.tsx` (lines 19-41 — add memo + accept `content` prop)
- Modify: `src/components/chat/MessageList.tsx` (line 126 — pass `content` instead of pre-parsed blocks)

- [ ] **Step 1: Refactor StreamingMessage to accept `content` and parse internally**

In `src/components/chat/StreamingMessage.tsx`:

Add `memo` and `useMemo` imports at line 3:

```typescript
import { Fragment, memo, useMemo } from 'react';
```

Add `parsedToStreamingBlocks` import:

```typescript
import { parsedToStreamingBlocks } from './message-parsers';
```

Change the props interface — replace `streamingBlocks: StreamingBlock[]` with `content: string`:

```typescript
interface StreamingMessageProps {
  content: string;
  isStreaming: boolean;
  completedAt?: string;
  messageId?: string;
  rowid?: number;
  sessionId?: string;
  feedback?: 'positive' | 'negative' | null;
  onFeedbackChange?: (feedback: 'positive' | 'negative' | null) => void;
  alwaysShowActions?: boolean;
}
```

Rename the component to `StreamingMessageImpl`, accept `content`, and memoize parsing:

```typescript
function StreamingMessageImpl({
  content,
  isStreaming,
  completedAt,
  messageId,
  rowid,
  sessionId,
  feedback,
  onFeedbackChange,
  alwaysShowActions,
}: StreamingMessageProps) {
  const { t } = useTranslation();
  const streamingBlocks = useMemo(
    () => parsedToStreamingBlocks(content),
    [content],
  );
```

Keep the rest of the function body identical (it already references `streamingBlocks`).

Export as memo:

```typescript
export const StreamingMessage = memo(StreamingMessageImpl);
```

Remove the old `export function StreamingMessage(...)` declaration.

- [ ] **Step 2: Update MessageList to pass `content` instead of parsed blocks**

In `src/components/chat/MessageList.tsx` at line 125-126:

Change:
```tsx
                <StreamingMessage
                  streamingBlocks={parsedToStreamingBlocks(message.content)}
```

To:
```tsx
                <StreamingMessage
                  content={message.content}
```

Remove the `parsedToStreamingBlocks` import from MessageList.tsx line 16 (it is now imported in StreamingMessage.tsx instead):

```typescript
// Remove this line:
// import { parsedToStreamingBlocks } from './message-parsers';
```

- [ ] **Step 3: Check for other usages of StreamingMessage**

Search for any other components that import and use `StreamingMessage` with the old `streamingBlocks` prop:

```bash
rg "StreamingMessage" src/ --type ts --type tsx -l
```

If any other files import `StreamingMessage`, update them to pass `content` instead of `streamingBlocks`. If `MessageList.tsx` is the only consumer (expected), no changes needed.

Also check if the `StreamingBlock` type import in `StreamingMessage.tsx` is still needed. If `streamingBlocks` is now derived internally and not in props, the `StreamingBlock` import may be unused — remove it if so.

- [ ] **Step 4: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

- [ ] **Step 5: Verify lint**

```bash
npm run lint
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/components/chat/StreamingMessage.tsx src/components/chat/MessageList.tsx
git commit -m "perf: memo StreamingMessage + useMemo parsedToStreamingBlocks

Move parsedToStreamingBlocks from MessageList JSX (runs every render for
every message) into StreamingMessage's useMemo (parsed once, cached).
Wrap StreamingMessage in memo to skip re-renders when props are unchanged."
```

---

## Task 5: Full verification

- [ ] **Step 1: Typecheck**

```bash
npm run typecheck
```

Expected: PASS — 0 errors

- [ ] **Step 2: Lint**

```bash
npm run lint
```

Expected: PASS — 0 errors

- [ ] **Step 3: Lint colors (manual)**

```bash
npm run lint:colors
```

Expected: PASS — 0 errors

- [ ] **Step 4: Unit tests**

```bash
npm run test:unit
```

Expected: PASS — all tests pass (600+)

- [ ] **Step 5: Production build**

```bash
npm run build
```

Expected: PASS — build completes without errors

- [ ] **Step 6: Commit (if any remaining files)**

```bash
git add -A
git commit -m "chore: session page cache — final verification"
```
