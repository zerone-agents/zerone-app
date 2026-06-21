# Session Page Cache — Design Spec

> Date: 2026-06-21
> Status: Approved
> Approach: A (LRU Cache + State Optimization)

## Problem

Switching between chat sessions in `/chat/[id]` is slow (300-800ms). Root causes:

1. **No data cache** — every switch re-fetches messages + session info from the API
2. **Serial render waterfall** — both requests must complete before ChatView mounts
3. **Synchronous state clearing** — page wipes 7+ state fields before fetching, causing a white-screen flash
4. **Per-render parsing** — `parsedToStreamingBlocks` runs `JSON.parse` on every render for every assistant message; `StreamingMessage` is not memoized

## Solution

Add a module-level in-memory LRU cache for the last 10 viewed sessions' messages + session metadata. On session switch, render instantly from cache, then silently revalidate in the background (stale-while-revalidate).

### Why module-level Map (not sessionStorage / localStorage)

- Zero serialization cost — objects stay in memory as-is
- `Map.get()` is O(1) — truly instant
- Messages are already in SQLite; the bottleneck is the HTTP round-trip + Next.js route handler + JSON serialization, not the DB query
- Follows existing patterns (`stream-session-manager` singleton, `agent-config-cache`)
- Lost on refresh — acceptable for an Electron app; first visit to each session falls back to normal fetch

## Architecture

### New Module: `src/lib/session-cache.ts`

```typescript
interface CachedSession {
  messages: Message[];
  hasMore: boolean;
  sessionInfo: {
    title: string;
    model: string;
    providerId: string;
    workspaceDirectory: string;
    workingDirectory: string;
    permissionProfile: string;
    agentId: string;
    extraDirectories: string[];
    isUserBound: boolean;
  };
  cachedAt: number;
}

const MAX_SIZE = 10;
const cache = new Map<string, CachedSession>();
```

### API

| Function | Signature | Purpose |
|----------|-----------|---------|
| `getSessionCache` | `(sessionId: string) => CachedSession \| undefined` | Read (promotes to MRU on hit) |
| `setSessionCache` | `(sessionId: string, data: CachedSession) => void` | Write (evicts oldest if > MAX_SIZE) |
| `updateCachedMessage` | `(sessionId: string, rowid: number, updater: (msg: Message) => Message) => void` | Update single message (streaming writes) |
| `appendCachedMessages` | `(sessionId: string, msgs: Message[]) => void` | Append new messages (user send / IM bridge) |
| `invalidateSessionCache` | `(sessionId: string) => void` | Remove one session (delete/rollback) |
| `clearAllSessionCache` | `() => void` | Clear all (workspace switch / logout) |

### LRU Eviction

Uses JS `Map` insertion ordering: `delete` + `set` re-promotes an entry to the end (newest). When `size > MAX_SIZE`, delete `cache.keys().next().value` (oldest).

## Data Flow

### Session Switch (cache hit)

```
User clicks session B in sidebar
  → page.tsx: id changes to B
  → Effect runs:
    1. getSessionCache('B') → hit
    2. Synchronously setState (messages, sessionInfo, flags)
    3. loading=false, sessionInfoLoaded=true
    4. ChatView renders immediately
  → Background: Promise.all([sessionInfo, messages]) fetch
  → On completion: update state if changed, setSessionCache('B', ...)
```

### Session Switch (cache miss — first visit / after refresh)

```
User clicks session B
  → getSessionCache('B') → undefined
  → setLoading(true), setSessionInfoLoaded(false) → spinner
  → Background: Promise.all fetch
  → On completion: setState + setSessionCache('B', ...)
  → ChatView renders
```

## Page Component Changes (`src/app/chat/[id]/page.tsx`)

### Merge two effects into one

Currently there are two `[id]`-keyed effects: one for session info (lines 123-174), one for messages (lines 176-216). They are merged into a single effect:

1. Synchronously read cache; if hit, populate state immediately
2. Fire `Promise.all([sessionInfoFetch, messagesFetch])` in background
3. On completion: update state, write cache

### Remove synchronous state clearing

Lines 126-133 (`setWorkingDirectory('')`, `setSessionModel('')`, etc.) and lines 178-181 (`setMessages([])`, etc.) are removed. Cache hit means state is populated instantly; cache miss means spinner (same as current).

### Render gate unchanged

```tsx
{loading || !sessionInfoLoaded ? (
  <SpinnerGap />
) : (
  <ChatView key={id} ... />
)}
```

With cache hit, `loading=false` and `sessionInfoLoaded=true` on first render, so ChatView mounts immediately. `key={id}` is retained (Approach A does not eliminate remount).

## Rendering Optimizations

### 4a. Memoize `StreamingMessage`

```typescript
// src/components/chat/StreamingMessage.tsx
export const StreamingMessage = memo(StreamingMessageImpl);
```

Currently unmemoized — any ChatView state change (e.g. `currentModel` update) re-renders all `StreamingMessage` instances.

### 4b. Memoize `parsedToStreamingBlocks`

Move the parse call from MessageList's JSX (inline, runs every render) into `StreamingMessage`'s own `useMemo`:

```typescript
function StreamingMessageImpl({ content, ... }: Props) {
  const streamingBlocks = useMemo(
    () => parsedToStreamingBlocks(content),
    [content],
  );
  // ...
}
```

## Cache Write/Invalidate Points

| Scenario | Call | Triggered By |
|----------|------|-------------|
| First load / revalidate complete | `setSessionCache` | page.tsx effect |
| User sends message | `appendCachedMessages` | ChatView / useChatSendMessage |
| Stream completion refetch | `setSessionCache` | useStreamSubscription |
| Message edit / rollback | `invalidateSessionCache` | ChatView rollback handler |
| Workspace switch | `clearAllSessionCache` | AppShell workspace change |

## Testing

### Unit tests (`src/__tests__/unit/session-cache.test.ts`)

- Write and read a session
- Evict oldest when exceeding MAX_SIZE (10)
- Re-promote entry to MRU on read
- Append messages to cached session
- Update single message by rowid
- Invalidate removes only target session
- Clear-all empties entire cache

### Regression

- Existing smoke tests verify page rendering doesn't break
- Memoization changes verified by existing smoke tests (behavior unchanged, only performance)

## Scope (Explicitly Out)

- **No `key={id}` removal** — Approach B (eliminate ChatView remount) deferred to follow-up if needed
- **No preload on hover** — Approach C can be layered on later
- **No React Query / SWR** — module-level Map is sufficient and follows existing patterns
- **No sessionStorage / localStorage** — in-memory only

## Expected Outcome

| Metric | Before | After |
|--------|--------|-------|
| Cache hit session switch | 300-800ms (network) | 50-150ms (remount only) |
| Cache miss session switch | 300-800ms | 300-800ms (unchanged) |
| Per-render message parsing | Every render × N messages | Memoized, skipped on unchanged |
