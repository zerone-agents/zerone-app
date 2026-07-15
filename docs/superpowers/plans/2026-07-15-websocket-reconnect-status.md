# WebSocket Reconnect Status Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show “Reconnecting…” in the active chat whenever the multiplexed chat WebSocket is recovering, without changing the backend session snapshot.

**Architecture:** Extend the existing WebSocket client with a typed external-store connection state and clear recovery only after an authoritative snapshot arrives. A small React hook subscribes through `useSyncExternalStore`, while a pure status helper lets `ChatView` derive whether its active session should replace the normal Waiting label with the localized reconnecting label.

**Tech Stack:** TypeScript strict mode, React 19, `useSyncExternalStore`, Next.js 16, Node test runner (`node:test` + `node:assert/strict`).

## Global Constraints

- Do not mutate `SessionStreamSnapshot` in response to transport changes.
- Do not classify a WebSocket disconnect as task failure.
- Preserve current ping timeout, reconnect delays, and `sinceSeq` behavior.
- Show reconnecting only for an active or already-reconnecting visible session.
- Keep English and Chinese translations synchronized.

---

### Task 1: WebSocket transport state machine

**Files:**
- Modify: `src/lib/chat-websocket-client.ts`
- Create: `src/__tests__/unit/chat-websocket-client.test.ts`

**Interfaces:**
- Produces: `export type ChatWebSocketConnectionState = 'connecting' | 'connected' | 'reconnecting'`
- Produces: `getChatWebSocketConnectionState(): ChatWebSocketConnectionState`
- Produces: `subscribeChatWebSocketConnection(listener: () => void): () => void`
- Preserves: `getChatWebSocketConnected(): boolean` as a compatibility wrapper returning `state === 'connected'`

- [ ] **Step 1: Write failing transport-state tests**

Create a controllable fake `WebSocket`, install a fake `window.electronAPI.env.getWebSocketPort`, dynamically import the client module with a cache-busting query, and verify these behaviors:

```typescript
it('stays connecting after open and becomes connected after the first snapshot', async () => {
  const client = await loadClient();
  client.subscribeChatWebSocket('session-a', () => {});
  await flushMicrotasks();

  const ws = FakeWebSocket.instances[0];
  ws.open();
  assert.equal(client.getChatWebSocketConnectionState(), 'connecting');

  ws.message(JSON.stringify(makeSnapshotMessage('session-a', 1)));
  assert.equal(client.getChatWebSocketConnectionState(), 'connected');
});

it('remains reconnecting after reopen until a valid snapshot arrives', async () => {
  const client = await connectThroughSnapshot('session-a');
  FakeWebSocket.instances[0].closeFromServer();
  assert.equal(client.getChatWebSocketConnectionState(), 'reconnecting');

  await flushTimers();
  const replacement = FakeWebSocket.instances[1];
  replacement.open();
  assert.equal(client.getChatWebSocketConnectionState(), 'reconnecting');

  replacement.message('{"type":"ping"}');
  assert.equal(client.getChatWebSocketConnectionState(), 'reconnecting');
  replacement.message(JSON.stringify(makeSnapshotMessage('session-a', 2)));
  assert.equal(client.getChatWebSocketConnectionState(), 'connected');
});

it('resubscribes after reconnect with the last accepted sequence', async () => {
  const client = await connectThroughSnapshot('session-a', 7);
  FakeWebSocket.instances[0].closeFromServer();
  await flushTimers();
  const replacement = FakeWebSocket.instances[1];
  replacement.open();

  assert.deepEqual(JSON.parse(replacement.sent[0]), {
    type: 'subscribe',
    sessionId: 'session-a',
    sinceSeq: 7,
  });
});
```

The test helper must restore `globalThis.window`, `globalThis.WebSocket`, and timer functions in `afterEach` so the singleton client cannot leak across tests.

- [ ] **Step 2: Run the new test and verify RED**

Run:

```bash
npm run test:unit -- src/__tests__/unit/chat-websocket-client.test.ts
```

Expected: FAIL because `getChatWebSocketConnectionState` and the three-state recovery behavior do not exist.

- [ ] **Step 3: Implement the minimal connection state**

In `src/lib/chat-websocket-client.ts`, replace the boolean with a typed state and central setter:

```typescript
export type ChatWebSocketConnectionState = 'connecting' | 'connected' | 'reconnecting';

let connectionState: ChatWebSocketConnectionState = 'connecting';
let hasConnectedSnapshot = false;

function setConnectionState(value: ChatWebSocketConnectionState): void {
  if (connectionState === value) return;
  connectionState = value;
  notifyConnectionListeners();
}
```

Apply transitions at the existing boundaries:

```typescript
// before creating a replacement socket
if (hasConnectedSnapshot) setConnectionState('reconnecting');

// on open: send subscriptions, but do not set connected

// after parsing a valid snapshot for a subscribed session
hasConnectedSnapshot = true;
setConnectionState('connected');

// on unexpected close/error
setConnectionState(hasConnectedSnapshot ? 'reconnecting' : 'connecting');
```

Export the typed getter and keep the boolean compatibility API:

```typescript
export function getChatWebSocketConnectionState(): ChatWebSocketConnectionState {
  return connectionState;
}

export function getChatWebSocketConnected(): boolean {
  return connectionState === 'connected';
}
```

Only a valid `snapshot` associated with a currently subscribed `sessionId` may set `connected`; ping, pong, malformed messages, and unrelated snapshots must not end recovery.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run:

```bash
npm run test:unit -- src/__tests__/unit/chat-websocket-client.test.ts
```

Expected: all transport-state tests PASS.

- [ ] **Step 5: Commit the transport state machine**

```bash
git add src/lib/chat-websocket-client.ts src/__tests__/unit/chat-websocket-client.test.ts
git commit -m "feat: expose WebSocket recovery state"
```

---

### Task 2: React connection-state subscription and status derivation

**Files:**
- Create: `src/hooks/useChatWebSocketConnection.ts`
- Create: `src/lib/chat-websocket-status.ts`
- Create: `src/__tests__/unit/chat-websocket-status.test.ts`

**Interfaces:**
- Consumes: `getChatWebSocketConnectionState()` and `subscribeChatWebSocketConnection()` from Task 1
- Produces: `useChatWebSocketConnection(): ChatWebSocketConnectionState`
- Produces: `shouldShowWebSocketReconnecting(phase, connectionState): boolean`

- [ ] **Step 1: Write failing status-derivation tests**

```typescript
import test from 'node:test';
import assert from 'node:assert/strict';

import { shouldShowWebSocketReconnecting } from '../../lib/chat-websocket-status';

test('shows reconnecting for an active session while transport recovers', () => {
  assert.equal(shouldShowWebSocketReconnecting('active', 'reconnecting'), true);
  assert.equal(shouldShowWebSocketReconnecting('reconnecting', 'reconnecting'), true);
});

test('keeps normal status for connected or terminal sessions', () => {
  assert.equal(shouldShowWebSocketReconnecting('active', 'connected'), false);
  assert.equal(shouldShowWebSocketReconnecting('completed', 'reconnecting'), false);
  assert.equal(shouldShowWebSocketReconnecting('stopped', 'reconnecting'), false);
  assert.equal(shouldShowWebSocketReconnecting('error', 'reconnecting'), false);
  assert.equal(shouldShowWebSocketReconnecting(undefined, 'reconnecting'), false);
});
```

- [ ] **Step 2: Run the new helper test and verify RED**

Run:

```bash
npm run test:unit -- src/__tests__/unit/chat-websocket-status.test.ts
```

Expected: FAIL because `src/lib/chat-websocket-status.ts` does not exist.

- [ ] **Step 3: Implement the pure helper and React hook**

Create `src/lib/chat-websocket-status.ts`:

```typescript
import type { ChatWebSocketConnectionState } from './chat-websocket-client';
import type { SessionStreamSnapshot } from '@/types';

export function shouldShowWebSocketReconnecting(
  phase: SessionStreamSnapshot['phase'] | undefined,
  connectionState: ChatWebSocketConnectionState,
): boolean {
  return connectionState === 'reconnecting'
    && (phase === 'active' || phase === 'reconnecting');
}
```

Create `src/hooks/useChatWebSocketConnection.ts`:

```typescript
import { useSyncExternalStore } from 'react';

import {
  getChatWebSocketConnectionState,
  subscribeChatWebSocketConnection,
} from '@/lib/chat-websocket-client';

export function useChatWebSocketConnection() {
  return useSyncExternalStore(
    subscribeChatWebSocketConnection,
    getChatWebSocketConnectionState,
    getChatWebSocketConnectionState,
  );
}
```

- [ ] **Step 4: Run the helper test and typecheck**

Run:

```bash
npm run test:unit -- src/__tests__/unit/chat-websocket-status.test.ts
npm run typecheck
```

Expected: helper tests PASS and TypeScript exits 0.

- [ ] **Step 5: Commit the hook and derivation helper**

```bash
git add src/hooks/useChatWebSocketConnection.ts src/lib/chat-websocket-status.ts src/__tests__/unit/chat-websocket-status.test.ts
git commit -m "feat: derive chat reconnect status"
```

---

### Task 3: Render localized reconnecting status in the active chat

**Files:**
- Modify: `src/components/chat/ChatView.tsx`
- Modify: `src/components/chat/MessageList.tsx`
- Modify: `src/components/chat/StreamingMessage.tsx`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`
- Create: `src/__tests__/unit/streaming-message-status.test.ts`

**Interfaces:**
- Consumes: `useChatWebSocketConnection()` and `shouldShowWebSocketReconnecting()` from Task 2
- Adds prop: `MessageListProps.isWebSocketReconnecting?: boolean`
- Adds prop: `StreamingMessageProps.isWebSocketReconnecting?: boolean`

- [ ] **Step 1: Write a failing source-level UI contract test**

The project does not use a React DOM unit-test renderer, so add a narrow source contract that verifies the localized reconnecting path is wired through all three components:

```typescript
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('active chat wires WebSocket reconnect state to the streaming placeholder', () => {
  const chatView = readFileSync('src/components/chat/ChatView.tsx', 'utf8');
  const messageList = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(chatView, /useChatWebSocketConnection/);
  assert.match(chatView, /shouldShowWebSocketReconnecting/);
  assert.match(messageList, /isWebSocketReconnecting/);
  assert.match(streamingMessage, /streaming\.reconnecting/);
});
```

- [ ] **Step 2: Run the UI contract test and verify RED**

Run:

```bash
npm run test:unit -- src/__tests__/unit/streaming-message-status.test.ts
```

Expected: FAIL because the reconnect state is not wired to the components.

- [ ] **Step 3: Wire the state through ChatView and MessageList**

In `ChatView.tsx`, subscribe and derive the visible-session flag:

```typescript
const webSocketConnectionState = useChatWebSocketConnection();
const isWebSocketReconnecting = shouldShowWebSocketReconnecting(
  streamSnapshot?.phase,
  webSocketConnectionState,
);
```

Pass `isWebSocketReconnecting` to `MessageList`. Add the typed optional prop in `MessageList.tsx` and forward it only to the live `StreamingMessage`, not historical messages.

- [ ] **Step 4: Render the localized recovery label**

Add synchronized translations:

```typescript
// src/i18n/en.ts
'streaming.reconnecting': 'Reconnecting...',

// src/i18n/zh.ts
'streaming.reconnecting': '正在重新连接...',
```

In `StreamingMessage.tsx`, add the optional boolean prop and render the status row during recovery even when prior blocks already exist:

```tsx
{isStreaming && (isWebSocketReconnecting || streamingBlocks.length === 0) && (
  <Reasoning isStreaming={true}>
    <ReasoningTrigger
      getThinkingMessage={() => (
        <Shimmer>
          {t(isWebSocketReconnecting ? 'streaming.reconnecting' : 'streaming.waiting')}
        </Shimmer>
      )}
    />
  </Reasoning>
)}
```

Existing blocks stay rendered during recovery, with the reconnecting row shown beneath them. Outside recovery, Waiting retains its current empty-stream behavior; no task failure is added.

- [ ] **Step 5: Run focused tests and static checks**

Run:

```bash
npm run test:unit -- src/__tests__/unit/chat-websocket-client.test.ts src/__tests__/unit/chat-websocket-status.test.ts src/__tests__/unit/streaming-message-status.test.ts
npm run typecheck
npm run lint
```

Expected: all focused tests PASS; typecheck and lint exit 0.

- [ ] **Step 6: Commit the UI behavior**

```bash
git add src/components/chat/ChatView.tsx src/components/chat/MessageList.tsx src/components/chat/StreamingMessage.tsx src/i18n/en.ts src/i18n/zh.ts src/__tests__/unit/streaming-message-status.test.ts
git commit -m "feat: show WebSocket reconnecting status"
```

---

### Task 4: Full verification

**Files:**
- Verify all modified files from Tasks 1–3

**Interfaces:**
- Consumes the complete feature; produces no new interface.

- [ ] **Step 1: Run the complete project test suite**

```bash
npm run test
```

Expected: typecheck and every unit test PASS with zero failures.

- [ ] **Step 2: Run lint and formatting checks**

```bash
npm run lint
git diff --check
```

Expected: both commands exit 0.

- [ ] **Step 3: Inspect final scope**

```bash
git status -sb
git diff main...HEAD --stat
git log --oneline main..HEAD
```

Expected: only the design, plan, transport state, hook/helper, UI wiring, translations, and their tests are present.
