# SSE 后台存活与重连恢复 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** agent streaming 与 renderer 连接解耦，系统休眠/合盖后 renderer 自动重连恢复，不报网络错误。

**Architecture:** server 侧新增 StreamRegistry 全局单例，拥有 agent stream 生命周期。renderer 是订阅者，断开后 agent 继续，重连时通过 resume 端点获取 snapshot 全量恢复 + 后续实时推送。

**Tech Stack:** Electron 40 + Next.js 16 (App Router) + React 19 + better-sqlite3 + open-agent-sdk

## Global Constraints

- TypeScript strict mode，type imports 用 `import type`
- 测试用 `node:test` + `node:assert/strict`，文件在 `src/__tests__/unit/*.test.ts`
- import 路径：测试用相对路径，源码用 `@/` 别名
- Electron 代码 `electron/*.ts` 用独立 tsconfig（ES2020/commonjs），esbuild 编译
- Dev/test 命令通过 Electron's Node：`ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron`
- 禁止 `eslint-disable`，禁止 `lucide-react`（用 `@phosphor-icons/react`）
- 商业组件禁止原生 `<button/input>`（用 `@/components/ui/*`）
- Conventional commits（feat/fix/refactor/chore）

## Spec 参考

`docs/superpowers/specs/2026-07-11-sse-background-resume-design.md`

## 文件结构

### 新建文件

| 文件 | 职责 |
|------|------|
| `src/lib/stream-registry.ts` | server 侧 StreamRegistry 单例：注册/订阅/fan-out/idle-timeout |
| `src/lib/stream-registry/snapshot.ts` | 从 `stream-blocks.ts` 抽取的平台无关 snapshot 构建纯函数 |
| `src/lib/stream-registry/types.ts` | ServerStreamState、Subscriber 类型定义 |
| `src/app/api/chat/sessions/[id]/stream/route.ts` | GET resume 端点 |
| `src/app/api/chat/sessions/[id]/stream-status/route.ts` | GET 轻量状态查询 |
| `src/__tests__/unit/stream-registry.test.ts` | StreamRegistry 单元测试 |

### 修改文件

| 文件 | 改动 |
|------|------|
| `src/app/api/chat/route.ts` | 移除 stream.tee() + request.signal abort 转发；改用 StreamRegistry |
| `src/lib/stream-session-manager/stream-blocks.ts` | 抽取纯函数到 snapshot.ts；保留 renderer 特定部分 |
| `src/lib/stream-session-manager/event-handlers.ts` | 移除 `showToast`/`window.dispatchEvent` 耦合，改为可选回调 |
| `src/lib/stream-session-manager.ts` | startStream 增加重连逻辑；runStream 增加断开检测 |
| `src/hooks/useStreamSubscription.ts` | 增加重连状态处理 |
| `src/types/index.ts` | 新增 `reconnecting` phase；resume 相关类型 |
| `electron/main.ts` | powerSaveBlocker IPC + backgroundThrottling:false（Phase 3） |
| `electron/preload.ts` | 暴露 power blocker IPC（Phase 3） |

---

## Phase 1: StreamRegistry + route.ts 解耦

### Task 1: 抽取 snapshot 构建纯函数

**Files:**
- Create: `src/lib/stream-registry/snapshot.ts`
- Create: `src/lib/stream-registry/types.ts`
- Modify: `src/lib/stream-session-manager/stream-blocks.ts`（re-export 保持兼容）
- Test: `src/__tests__/unit/stream-registry-snapshot.test.ts`

**Interfaces:**
- Produces: `ServerStreamState` 类型、`applySSEEvent(state, event)` 纯函数、`buildServerSnapshot(state)` 纯函数

**背景：** 当前 `stream-blocks.ts` 的 `updateOrAppendTextBlock`、`insertToolUseBlock`、`insertToolResultBlock` 等函数操作 `ActiveStream` 对象（含 `streamingBlocksArray`、`accumulatedText` 等）。这些函数本身是纯逻辑，但 `ActiveStream` 含 renderer 特定字段（`_emitRafId`、`sendMessageFn`、`idleCheckTimer`）。需抽取一个平台无关的核心结构。

- [ ] **Step 1: 定义 ServerStreamState 类型**

Create `src/lib/stream-registry/types.ts`:
```typescript
import type { StreamingBlock, SessionStreamSnapshot, ToolUseInfo, ToolResultInfo } from '@/types';

/** server 侧 stream 状态核心字段（与 ActiveStream 的共享部分同构） */
export interface ServerStreamState {
  sessionId: string;
  sdkSessionId: string;
  snapshot: SessionStreamSnapshot;
  subscribers: Map<string, Subscriber>;
  abortController: AbortController;
  lastEventTime: number;
  startedAt: number;
  // 累积器（与 ActiveStream 同构）
  accumulatedText: string;
  accumulatedReasoning: string;
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
}

export interface Subscriber {
  id: string;
  controller: ReadableStreamDefaultController;
}

export const STREAM_IDLE_TIMEOUT_MS = 3_600_000;
export const GC_DELAY_MS = 5 * 60 * 1000;
```

- [ ] **Step 2: 抽取 buildSnapshot 纯函数**

Create `src/lib/stream-registry/snapshot.ts`:
```typescript
import type { ServerStreamState } from './types';
import type { SessionStreamSnapshot } from '@/types';

/** 从 ServerStreamState 构建 SessionStreamSnapshot（与 stream-blocks.ts buildSnapshot 同构） */
export function buildServerSnapshot(state: ServerStreamState): SessionStreamSnapshot {
  return {
    sessionId: state.sessionId,
    phase: state.snapshot.phase,
    streamingContent: state.accumulatedText,
    streamingReasoning: state.accumulatedReasoning,
    streamingBlocks: state.streamingBlocksArray,
    toolUses: state.toolUsesArray,
    toolResults: state.toolResultsArray,
    streamingToolOutput: state.toolOutputAccumulated,
    statusText: state.snapshot.statusText,
    pendingPermission: state.snapshot.pendingPermission,
    permissionResolved: state.snapshot.permissionResolved,
    startedAt: state.startedAt,
    completedAt: state.snapshot.completedAt,
    error: state.snapshot.error,
    errorCode: state.snapshot.errorCode,
    errorParams: state.snapshot.errorParams,
    finalMessageContent: state.snapshot.finalMessageContent,
    pendingQuestions: state.snapshot.pendingQuestions,
  };
}
```

- [ ] **Step 3: 让 stream-blocks.ts 的 block 操作函数接受 ServerStreamState**

当前 `stream-blocks.ts` 的函数签名用 `ActiveStream`。由于 `ServerStreamState` 与 `ActiveStream` 的共享字段同构（`streamingBlocksArray`、`accumulatedText` 等），这些函数可改为接受一个更宽泛的类型。

Modify `src/lib/stream-session-manager/stream-blocks.ts`，将 block 操作函数（`updateOrAppendTextBlock`、`insertToolUseBlock`、`insertToolResultBlock`、`insertChildToolUseBlock`、`insertChildToolResultBlock`、`markChildTaskDone`、`updateOrCreateCompactBlock`、`handleRetry`、`clearRetryBannerIfAny`、`markBlocksComplete`）的参数类型从 `ActiveStream` 改为：

```typescript
// 共享核心字段（ActiveStream 和 ServerStreamState 都满足）
export type StreamCore = {
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  accumulatedText: string;
  accumulatedReasoning: string;
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
  sessionId: string;
};
```

将上述函数的参数从 `stream: ActiveStream` 改为 `stream: StreamCore`。`ActiveStream` 满足 `StreamCore`（结构子类型），`ServerStreamState` 也满足。

- [ ] **Step 4: 写 snapshot 构建测试**

Create `src/__tests__/unit/stream-registry-snapshot.test.ts`:
```typescript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServerSnapshot } from '../../lib/stream-registry/snapshot';
import type { ServerStreamState } from '../../lib/stream-registry/types';

test('buildServerSnapshot reflects accumulated state', () => {
  const state: ServerStreamState = {
    sessionId: 's1', sdkSessionId: 'sdk1',
    snapshot: { sessionId: 's1', phase: 'active', streamingContent: '', streamingReasoning: '',
      streamingBlocks: [], toolUses: [], toolResults: [], streamingToolOutput: '',
      statusText: undefined, pendingPermission: null, permissionResolved: null,
      startedAt: 1000, completedAt: null, error: null, errorCode: null, errorParams: null,
      finalMessageContent: null, pendingQuestions: [] },
    subscribers: new Map(), abortController: new AbortController(),
    lastEventTime: 1000, startedAt: 1000,
    accumulatedText: 'hello', accumulatedReasoning: 'thinking',
    streamingBlocksArray: [{ id: 'b1', type: 'text', content: 'hello', isStreaming: false }],
    toolUsesArray: [], toolResultsArray: [], toolOutputAccumulated: '',
    toolTimeoutInfo: null, isIdleTimeout: false,
  };
  const snap = buildServerSnapshot(state);
  assert.equal(snap.streamingContent, 'hello');
  assert.equal(snap.streamingReasoning, 'thinking');
  assert.equal(snap.streamingBlocks.length, 1);
  assert.equal(snap.phase, 'active');
});
```

- [ ] **Step 5: 运行测试**

Run: `npm run test:unit -- --test-name-pattern="buildServerSnapshot"`
Expected: PASS

- [ ] **Step 6: typecheck**

Run: `npm run typecheck`
Expected: 无错误（StreamCore 改动不应破坏 ActiveStream 现有用法）

- [ ] **Step 7: Commit**

```bash
git add src/lib/stream-registry/ src/__tests__/unit/stream-registry-snapshot.test.ts src/lib/stream-session-manager/stream-blocks.ts
git commit -m "refactor: extract platform-agnostic snapshot logic for stream registry"
```

---

### Task 2: 创建 StreamRegistry 模块

**Files:**
- Create: `src/lib/stream-registry.ts`
- Test: `src/__tests__/unit/stream-registry.test.ts`

**Interfaces:**
- Consumes: `ServerStreamState`、`buildServerSnapshot`、stream-blocks 的 block 操作函数
- Produces: `StreamRegistry` 单例（`register`/`subscribe`/`unsubscribe`/`interrupt`/`getStatus`）

- [ ] **Step 1: 写 StreamRegistry 核心测试**

Create `src/__tests__/unit/stream-registry.test.ts`:
```typescript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStreamRegistry } from '../../lib/stream-registry';

function makeFakeSSEStream(events: string[]): ReadableStream<string> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(e));
      controller.close();
    }
  });
}

test('register creates state and subscribe receives events', async () => {
  const reg = getStreamRegistry();
  const stream = makeFakeSSEStream(['data: {"type":"text","text":"hi"}\n\n']);
  reg.register('s1', stream, { sessionId: 's1', sdkSessionId: 'sdk1' });
  const sub = reg.subscribe('s1');
  const reader = sub.getReader();
  const decoder = new TextDecoder();
  const { value } = await reader.read();
  const text = decoder.decode(value);
  assert.ok(text.includes('snapshot') || text.includes('data:'));
  reg.interrupt('s1');
});

test('getStatus returns active for registered stream', () => {
  const reg = getStreamRegistry();
  const stream = makeFakeSSEStream([]);
  reg.register('s2', stream, { sessionId: 's2', sdkSessionId: 'sdk2' });
  const status = reg.getStatus('s2');
  assert.equal(status.active, true);
  reg.interrupt('s2');
});

test('unsubscribe does not abort agent', async () => {
  const reg = getStreamRegistry();
  const stream = makeFakeSSEStream(['data: {"type":"text","text":"hi"}\n\n']);
  reg.register('s3', stream, { sessionId: 's3', sdkSessionId: 'sdk3' });
  const sub = reg.subscribe('s3');
  const reader = sub.getReader();
  await reader.read();
  reader.cancel();  // renderer 断开
  // agent stream 不应被 abort
  assert.equal(reg.getStatus('s3').active, true);
  reg.interrupt('s3');
});

test('subscribe after disconnect delivers snapshot', async () => {
  const reg = getStreamRegistry();
  const stream = makeFakeSSEStream(['data: {"type":"text","text":"hi"}\n\n']);
  reg.register('s4', stream, { sessionId: 's4', sdkSessionId: 'sdk4' });
  // 等 stream 消费完
  await new Promise(r => setTimeout(r, 100));
  // 重连
  const sub = reg.subscribe('s4');
  const reader = sub.getReader();
  const { value } = await reader.read();
  const text = new TextDecoder().decode(value);
  // 首个事件应为 snapshot 全量
  assert.ok(text.includes('snapshot'));
  reg.interrupt('s4');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test:unit -- --test-name-pattern="StreamRegistry"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 StreamRegistry**

Create `src/lib/stream-registry.ts`:
```typescript
import type { ServerStreamState, Subscriber } from './stream-registry/types';
import { buildServerSnapshot } from './stream-registry/snapshot';
import { STREAM_IDLE_TIMEOUT_MS, GC_DELAY_MS } from './stream-registry/types';
import type { SessionStreamSnapshot } from '@/types';

const GLOBAL_KEY = '__streamRegistry__' as const;

export class StreamRegistry {
  private states = new Map<string, ServerStreamState>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  static getInstance(): StreamRegistry {
    if (!(globalThis as Record<string, unknown>)[GLOBAL_KEY]) {
      (globalThis as Record<string, unknown>)[GLOBAL_KEY] = new StreamRegistry();
    }
    return (globalThis as Record<string, unknown>)[GLOBAL_KEY] as StreamRegistry;
  }

  register(sessionId: string, agentStream: ReadableStream<string>, opts: { sdkSessionId: string }): void {
    // 若已有活跃 stream，先 interrupt
    if (this.states.has(sessionId)) this.interrupt(sessionId);

    const state: ServerStreamState = {
      sessionId,
      sdkSessionId: opts.sdkSessionId,
      snapshot: {
        sessionId, phase: 'active', streamingContent: '', streamingReasoning: '',
        streamingBlocks: [], toolUses: [], toolResults: [], streamingToolOutput: '',
        statusText: undefined, pendingPermission: null, permissionResolved: null,
        startedAt: Date.now(), completedAt: null, error: null, errorCode: null,
        errorParams: null, finalMessageContent: null, pendingQuestions: [],
      },
      subscribers: new Map(),
      abortController: new AbortController(),
      lastEventTime: Date.now(),
      startedAt: Date.now(),
      accumulatedText: '', accumulatedReasoning: '',
      streamingBlocksArray: [], toolUsesArray: [], toolResultsArray: [],
      toolOutputAccumulated: '', toolTimeoutInfo: null, isIdleTimeout: false,
    };
    this.states.set(sessionId, state);
    this.startIdleCheck();
    this.consumeStream(sessionId, agentStream).catch(err => {
      console.error(`[StreamRegistry] consume error for ${sessionId}:`, err);
    });
  }

  private async consumeStream(sessionId: string, stream: ReadableStream<string>): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        state.lastEventTime = Date.now();
        // fan-out 原始 chunk 给所有订阅者
        const encoded = new TextEncoder().encode(chunk);
        for (const sub of state.subscribers.values()) {
          try { sub.controller.enqueue(encoded); } catch { /* subscriber 已断开 */ }
        }
        // TODO Phase 1.3: 解析事件更新 snapshot（需复用 event-handlers 逻辑）
      }
      // stream 正常结束
      state.snapshot = { ...buildServerSnapshot(state), phase: 'completed', completedAt: Date.now() };
      this.notifySubscribersSnapshot(state);
      this.scheduleGC(sessionId);
    } catch (err) {
      if (state.abortController.signal.aborted) {
        state.snapshot = { ...buildServerSnapshot(state), phase: 'stopped', completedAt: Date.now() };
      } else {
        const msg = err instanceof Error ? err.message : 'Unknown error';
        state.snapshot = { ...buildServerSnapshot(state), phase: 'error', completedAt: Date.now(), error: msg, errorCode: 'streamError.general' };
      }
      this.notifySubscribersSnapshot(state);
      this.scheduleGC(sessionId);
    }
  }

  subscribe(sessionId: string): ReadableStream<Uint8Array> | null {
    const state = this.states.get(sessionId);
    if (!state) return null;
    // 原子操作：先构建 snapshot，再注册 subscriber
    const snapshot = buildServerSnapshot(state);
    const subId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new ReadableStream({
      start(controller) {
        const sub: Subscriber = { id: subId, controller };
        state.subscribers.set(subId, sub);
        // 发送 snapshot 全量恢复事件
        const snapEvent = `data: ${JSON.stringify({ type: 'snapshot', snapshot })}\n\n`;
        controller.enqueue(new TextEncoder().encode(snapEvent));
      },
      cancel() {
        state.subscribers.delete(subId);
      },
    });
  }

  interrupt(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (!state) return;
    state.abortController.abort();
  }

  getStatus(sessionId: string): { active: boolean; phase?: string; startedAt?: number } {
    const state = this.states.get(sessionId);
    if (!state) return { active: false };
    return { active: state.snapshot.phase === 'active', phase: state.snapshot.phase, startedAt: state.startedAt };
  }

  getSnapshot(sessionId: string): SessionStreamSnapshot | null {
    const state = this.states.get(sessionId);
    return state ? buildServerSnapshot(state) : null;
  }

  private notifySubscribersSnapshot(state: ServerStreamState): void {
    const snap = buildServerSnapshot(state);
    const event = `data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`;
    const encoded = new TextEncoder().encode(event);
    for (const sub of state.subscribers.values()) {
      try { sub.controller.enqueue(encoded); } catch { /* ignore */ }
    }
  }

  private startIdleCheck(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      for (const [sid, state] of this.states) {
        if (state.snapshot.phase !== 'active') continue;
        if (Date.now() - state.lastEventTime > STREAM_IDLE_TIMEOUT_MS) {
          state.isIdleTimeout = true;
          this.interrupt(sid);
        }
      }
    }, 5_000);
  }

  private scheduleGC(sessionId: string): void {
    setTimeout(() => {
      const state = this.states.get(sessionId);
      if (!state) return;
      // 关闭所有残留订阅者
      for (const sub of state.subscribers.values()) {
        try { sub.controller.close(); } catch { /* ignore */ }
      }
      this.states.delete(sessionId);
    }, GC_DELAY_MS);
  }
}

export function getStreamRegistry(): StreamRegistry {
  return StreamRegistry.getInstance();
}
```

- [ ] **Step 4: 运行测试**

Run: `npm run test:unit -- --test-name-pattern="StreamRegistry"`
Expected: 核心测试 PASS

- [ ] **Step 5: typecheck**

Run: `npm run typecheck`
Expected: 无错误

- [ ] **Step 6: Commit**

```bash
git add src/lib/stream-registry.ts src/__tests__/unit/stream-registry.test.ts
git commit -m "feat: add StreamRegistry server-side stream ownership"
```

---

### Task 3: route.ts 解耦 — 移除 abort 转发，改用 StreamRegistry

**Files:**
- Modify: `src/app/api/chat/route.ts`

**背景：** 当前 route.ts 第 67-70 行把 `request.signal` abort 转发给 agent。第 120 行 `stream.tee()`。改为：agent stream 注册到 StreamRegistry，renderer 通过 registry.subscribe() 获取 SSE。`request.signal` 仅取消订阅，不 abort agent。

- [ ] **Step 1: 修改 route.ts**

Modify `src/app/api/chat/route.ts`，替换第 67-140 行：

```typescript
// 移除：
// const abortController = new AbortController();
// request.signal.addEventListener('abort', () => { abortController.abort(); });
// const [streamForClient, streamForCollect] = stream.tee();
// return new Response(streamForClient, { ... });

// 改为：
import { getStreamRegistry } from '@/lib/stream-registry';

// agent stream（不再传 abortController 受 request.signal 控制）
const agentStream = streamChat({
  // ... 保持原有参数，但 abortController 由 registry 管理
  abortController: undefined, // Phase 1 暂留，registry 内部创建
  // ... 其余参数不变
});

// 注册到 registry
const registry = getStreamRegistry();
registry.register(sessionId, agentStream, { sdkSessionId: session.sdk_session_id || '' });

// 获取首个订阅 SSE
const sseStream = registry.subscribe(sessionId);
if (!sseStream) {
  throw new Error('Failed to subscribe to stream');
}

// collector 仍从 agent stream 消费（registry 内部 tee 或 collector 改造）
// Phase 1 临时方案：registry 内部 tee 给 collector
const lockRenewalInterval = setInterval(() => {
  try { renewSessionLock(sessionId, lockId, 600); } catch { /* best effort */ }
}, 60_000);

// 注：collectStreamResponse 需要一个 stream 来源。
// Phase 1 临时：registry 消费时同步调用 collector 逻辑
// （Task 5 会重构 collector 为事件驱动）
setPendingCollect(sessionId, registry.waitForCompletion(sessionId).then(() => {
  deletePendingCollect(sessionId);
  clearInterval(lockRenewalInterval);
  releaseSessionLock(sessionId, lockId);
  setSessionRuntimeStatus(sessionId, 'idle');
}));

// renderer 断开时仅取消订阅（request.signal 不再 abort agent）
request.signal.addEventListener('abort', () => {
  // 仅移除当前订阅者，agent 不受影响
  // registry 内部 ReadableStream 的 cancel 会自动移除 subscriber
});

return new Response(sseStream, {
  headers: {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  },
});
```

**注意：** `streamChat` 的 `abortController` 参数需要调整。当前 `streamChat` 内部用 `abortController` 控制 SDK。Phase 1 中，registry 创建自己的 `abortController`，需要传给 `streamChat`。

修改 `streamChat` 调用：从 registry 获取 `abortController`：
```typescript
// 先创建 registry state 以获取 abortController
const registry = getStreamRegistry();
// register 内部创建 abortController
registry.register(sessionId, null as any, { sdkSessionId: session.sdk_session_id || '' });
// 临时：register 接受 null stream，稍后 attach
```

**更简洁的方案：** 调整 `register` 签名，接受 `createStream: (abortController) => ReadableStream`：
```typescript
registry.register(sessionId, {
  sdkSessionId: session.sdk_session_id || '',
  createStream: (ac: AbortController) => streamChat({ ...originalOpts, abortController: ac }),
});
```

调整 `StreamRegistry.register` 实现：
```typescript
register(sessionId: string, opts: { sdkSessionId: string; createStream: (ac: AbortController) => ReadableStream<string> }): void {
  // ... 创建 state（含 abortController）
  const agentStream = opts.createStream(state.abortController);
  this.consumeStream(sessionId, agentStream);
}
```

- [ ] **Step 2: 补充 registry.waitForCompletion 方法**

Add to `src/lib/stream-registry.ts`:
```typescript
private completionResolvers = new Map<string, () => void>();

register(...): void {
  // ... 原有逻辑
  this.completionResolvers.set(sessionId, () => {});
}

waitForCompletion(sessionId: string): Promise<void> {
  const state = this.states.get(sessionId);
  if (!state || state.snapshot.phase !== 'active') return Promise.resolve();
  return new Promise(resolve => {
    const check = () => {
      const s = this.states.get(sessionId);
      if (!s || s.snapshot.phase !== 'active') { resolve(); return; }
      setTimeout(check, 500);
    };
    check();
  });
}
```

- [ ] **Step 3: typecheck + 手动验证**

Run: `npm run typecheck`
然后 `npm run dev`，发消息，确认 streaming 正常工作。

- [ ] **Step 4: 验证 renderer 断开不 abort agent**

手动测试：发消息 → 在 streaming 中途关闭窗口/刷新 → 重新打开 → 确认 agent 仍在 DB 写入（检查 messages 表）。

- [ ] **Step 5: Commit**

```bash
git add src/app/api/chat/route.ts src/lib/stream-registry.ts
git commit -m "feat: decouple agent stream from renderer connection

Agent no longer aborts when renderer disconnects. StreamRegistry owns
the stream lifecycle; renderer is a subscriber whose cancellation
only removes it from the fan-out list."
```

---

### Task 4: snapshot 更新逻辑接入 registry 消费循环

**Files:**
- Modify: `src/lib/stream-registry.ts`（consumeStream 的 TODO）
- Modify: `src/lib/stream-session-manager/event-handlers.ts`（解耦 showToast/window）

**背景：** registry 的 `consumeStream` 当前只 fan-out 原始 chunk，不更新 snapshot。需要解析 SSE 事件并更新 snapshot，复用 `event-handlers.ts` 的逻辑。但 `event-handlers.ts` 依赖 `showToast`（browser）和 `window.dispatchEvent`（browser）。

- [ ] **Step 1: 解耦 event-handlers 的 browser 依赖**

Modify `src/lib/stream-session-manager/event-handlers.ts`：

将 `showToast` 调用改为可选回调：
```typescript
export interface EventHandlerParams {
  stream: StreamCore;
  params: StartStreamParams;
  markActive: () => void;
  onStop?: () => void;
  // 新增：可选的 browser 副作用回调
  onShowToast?: (msg: string) => void;
  onFileTreeRefresh?: () => void;
}
```

将 `showToast(...)` 调用替换为 `deps.onShowToast?.(...)`。
将 `window.dispatchEvent(...)` 替换为 `deps.onFileTreeRefresh?.()`。

renderer 侧调用 `createEventHandlers` 时传入：
```typescript
createEventHandlers({
  stream, params, markActive, onStop,
  onShowToast: (msg) => showToast(msg),
  onFileTreeRefresh: () => window.dispatchEvent(new CustomEvent('refresh-file-tree')),
});
```

- [ ] **Step 2: registry 消费循环接入 event-handlers**

在 `StreamRegistry.consumeStream` 中，解析 SSE 并调用 event handlers 更新 snapshot：

```typescript
import { createEventHandlers } from './stream-session-manager/event-handlers';
import { consumeSSEStream } from './hooks/useSSEStream'; // 需确认无 browser 依赖
import { buildServerSnapshot } from './stream-registry/snapshot';
import { emit as _emit, markBlocksComplete, scheduleGC } from './stream-session-manager/stream-blocks';
```

**注意：** `consumeSSEStream` 在 `src/hooks/useSSEStream.ts`，需确认它不依赖 browser API（只用 `TextDecoder` 和 `reader.read()`，Node.js 均可用）。如果有 browser 依赖，抽取纯函数版本。

在 `consumeStream` 中：
```typescript
private async consumeStream(sessionId: string, stream: ReadableStream<string>): Promise<void> {
  const state = this.states.get(sessionId);
  if (!state) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();

  // 用 event handlers 更新 state（server 侧无 toast/window 回调）
  const callbacks = createEventHandlers({
    stream: state as unknown as ActiveStream, // StreamCore 兼容
    params: {} as StartStreamParams,
    markActive: () => { state.lastEventTime = Date.now(); },
  });

  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      // fan-out 原始 chunk
      const encoded = new TextEncoder().encode(chunk);
      for (const sub of state.subscribers.values()) {
        try { sub.controller.enqueue(encoded); } catch {}
      }
      // 解析并更新 snapshot
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        try {
          const event = JSON.parse(line.slice(6));
          // 调用对应的 callback 更新 state
          this.applyEventToState(state, event, callbacks);
        } catch {}
      }
    }
    markBlocksComplete(state);
    state.snapshot = { ...buildServerSnapshot(state), phase: 'completed', completedAt: Date.now() };
    this.notifySubscribersSnapshot(state);
    this.scheduleGC(sessionId);
  } catch (err) {
    // ... 错误处理（同 Task 2 实现）
  }
}
```

- [ ] **Step 3: 实现 applyEventToState**

```typescript
private applyEventToState(state: ServerStreamState, event: SSEEvent, callbacks: SSECallbacks): void {
  switch (event.type) {
    case 'text': callbacks.onText(event.text, event.parent_tool_use_id, event.task_index, event.task_description); break;
    case 'reasoning': callbacks.onReasoning(event.reasoning, event.parent_tool_use_id, event.task_index, event.task_description); break;
    case 'tool_use': callbacks.onToolUse(event.tool); break;
    case 'tool_result': callbacks.onToolResult(event.tool_result, event.metadata); break;
    // ... 其余事件类型
  }
}
```

- [ ] **Step 4: typecheck + 测试**

Run: `npm run typecheck && npm run test:unit`

- [ ] **Step 5: 手动验证 streaming 正常**

`npm run dev`，发消息，确认 streaming blocks 正常显示（text、tool_use、tool_result）。

- [ ] **Step 6: Commit**

```bash
git add src/lib/stream-registry.ts src/lib/stream-session-manager/event-handlers.ts
git commit -m "feat: integrate snapshot updates into registry consume loop"
```

---

## Phase 2: Resume 端点 + renderer 重连

### Task 5: 新增 stream-status 和 stream resume 端点

**Files:**
- Create: `src/app/api/chat/sessions/[id]/stream-status/route.ts`
- Create: `src/app/api/chat/sessions/[id]/stream/route.ts`

- [ ] **Step 1: stream-status 端点**

Create `src/app/api/chat/sessions/[id]/stream-status/route.ts`:
```typescript
import { NextRequest, NextResponse } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: sessionId } = await params;
  const registry = getStreamRegistry();
  const status = registry.getStatus(sessionId);
  return NextResponse.json(status);
}
```

- [ ] **Step 2: stream resume 端点**

Create `src/app/api/chat/sessions/[id]/stream/route.ts`:
```typescript
import { NextRequest } from 'next/server';
import { getStreamRegistry } from '@/lib/stream-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: sessionId } = await params;
  const registry = getStreamRegistry();
  const sseStream = registry.subscribe(sessionId);
  if (!sseStream) {
    return new Response(null, { status: 404 });
  }
  return new Response(sseStream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}
```

- [ ] **Step 3: typecheck**

Run: `npm run typecheck`

- [ ] **Step 4: Commit**

```bash
git add src/app/api/chat/sessions/
git commit -m "feat: add stream resume and status endpoints"
```

---

### Task 6: renderer 重连逻辑

**Files:**
- Modify: `src/lib/stream-session-manager.ts`（runStream 增加重连）
- Modify: `src/types/index.ts`（新增 reconnecting phase）
- Modify: `src/hooks/useStreamSubscription.ts`（重连状态处理）
- Modify: `src/i18n/zh.ts` + `src/i18n/en.ts`（重连中文案）

- [ ] **Step 1: 新增 reconnecting phase 类型**

Modify `src/types/index.ts`，在 SessionStreamSnapshot 的 phase 联合类型中加入 `'reconnecting'`。

- [ ] **Step 2: i18n 文案**

Add to `src/i18n/zh.ts`:
```typescript
'streamError.reconnecting': '连接中断，正在重新连接...',
'streamError.reconnectFailed': '重新连接失败，请刷新页面',
```

Add to `src/i18n/en.ts`:
```typescript
'streamError.reconnecting': 'Connection interrupted, reconnecting...',
'streamError.reconnectFailed': 'Reconnect failed, please refresh the page',
```

- [ ] **Step 3: runStream 增加重连检测**

Modify `src/lib/stream-session-manager.ts` 的 `runStream` catch 块。

当前 catch 块（第 158-284 行）在非 AbortError 时直接标记 `phase: 'error'`。改为：

```typescript
} catch (error) {
  cleanupTimers(stream);

  if (error instanceof DOMException && error.name === 'AbortError') {
    // ... 保持原有 AbortError 处理（idle/tool/user stop）
  } else {
    // 非主动 abort → 意外断开，尝试重连
    if (!stream.abortController.signal.aborted) {
      // 标记 reconnecting，不报错
      stream.snapshot = {
        ...buildSnapshot(stream),
        phase: 'reconnecting',
        statusText: 'reconnecting',
      };
      emit(stream, 'snapshot-updated');
      // 启动重连
      this.attemptReconnect(stream, params).catch(err => {
        console.error('[stream] reconnect failed:', err);
        // 重连彻底失败，从 DB 加载
        fetchMessagesWithRetry(stream.sessionId, /* setMessages */, new AbortController().signal, { errorMsg: null, expectAssistant: false });
      });
      return;
    }
    // 主动 abort 的非 AbortError → 原有错误处理
    // ... 原有 error 处理
  }
}
```

- [ ] **Step 4: 实现 attemptReconnect**

Add to `src/lib/stream-session-manager.ts`:

```typescript
const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000];
const RECONNECT_MAX_DELAY = 30000;

async function attemptReconnect(stream: ActiveStream, params: StartStreamParams): Promise<boolean> {
  let attempt = 0;
  while (!stream.abortController.signal.aborted) {
    const delay = attempt < RECONNECT_DELAYS.length ? RECONNECT_DELAYS[attempt] : RECONNECT_MAX_DELAY;
    await new Promise(r => setTimeout(r, delay));
    if (stream.abortController.signal.aborted) return false;

    try {
      // 查询 stream 状态
      const statusRes = await fetch(`/api/chat/sessions/${encodeURIComponent(stream.sessionId)}/stream-status`);
      const status = await statusRes.json();
      if (!status.active) {
        // stream 已结束，从 DB 加载
        return false;
      }
      // 重连
      const res = await fetch(`/api/chat/sessions/${encodeURIComponent(stream.sessionId)}/stream`, {
        signal: stream.abortController.signal,
      });
      if (!res.ok) { attempt++; continue; }

      const reader = res.body?.getReader();
      if (!reader) { attempt++; continue; }

      // 恢复正常 streaming
      stream.snapshot.phase = 'active';
      stream.snapshot.statusText = undefined;
      emit(stream, 'snapshot-updated');

      const callbacks = createEventHandlers({ stream, params, markActive: () => { stream.lastEventTime = Date.now(); } });
      await consumeSSEStream(reader, callbacks);
      return true;
    } catch {
      attempt++;
    }
  }
  return false;
}
```

- [ ] **Step 5: useStreamSubscription 处理 reconnecting phase**

Modify `src/hooks/useStreamSubscription.ts`，在 subscribe callback 中处理 `reconnecting` phase：

```typescript
if (event.type === 'phase-changed' && event.snapshot.phase === 'reconnecting') {
  // 不清除 streamingSessionId，保持 UI 显示 streaming 状态 + "重新连接中" 提示
  setStreamingSessionId(sessionId);
}
```

- [ ] **Step 6: typecheck + 手动验证**

Run: `npm run typecheck`
手动测试：发消息 → streaming 中途断网（开发者工具 → Offline）→ 确认显示"重新连接中" → 恢复网络 → 确认自动恢复 streaming。

- [ ] **Step 7: Commit**

```bash
git add src/lib/stream-session-manager.ts src/types/index.ts src/hooks/useStreamSubscription.ts src/i18n/
git commit -m "feat: automatic reconnection after unexpected disconnect

Renderer detects non-abort stream errors and attempts reconnection
with exponential backoff. Server resume endpoint delivers full
snapshot then continues real-time fan-out."
```

---

### Task 7: snapshot 事件的前端处理

**Files:**
- Modify: `src/hooks/useSSEStream/event-handlers.ts`

**背景：** resume 端点首个事件是 `{ type: 'snapshot', snapshot: {...} }`。前端需要处理这个事件类型，用 snapshot 全量重置 UI streamingBlocks。

- [ ] **Step 1: 处理 snapshot 事件**

Modify `src/hooks/useSSEStream/event-handlers.ts`，在 SSE 事件分发中新增 `snapshot` case：

```typescript
case 'snapshot': {
  // 全量恢复：用 server snapshot 重置本地状态
  const { snapshot } = event as { snapshot: SessionStreamSnapshot };
  // 更新 stream 的所有累积器
  stream.accumulatedText = snapshot.streamingContent || '';
  stream.accumulatedReasoning = snapshot.streamingReasoning || '';
  stream.streamingBlocksArray = snapshot.streamingBlocks || [];
  stream.toolUsesArray = snapshot.toolUses || [];
  stream.toolResultsArray = snapshot.toolResults || [];
  stream.toolOutputAccumulated = snapshot.streamingToolOutput || '';
  stream.snapshot = snapshot;
  emit(stream, 'snapshot-updated');
  break;
}
```

- [ ] **Step 2: typecheck + 手动验证**

Run: `npm run typecheck`
手动测试：发消息 → 断网 → 恢复 → 确认 UI 恢复到当前 streaming 状态（不丢已有内容）。

- [ ] **Step 3: Commit**

```bash
git add src/hooks/useSSEStream/event-handlers.ts
git commit -m "feat: handle snapshot event for full UI restore on reconnect"
```

---

## Phase 3: powerSaveBlocker（后续）

### Task 8: powerSaveBlocker IPC + backgroundThrottling

**Files:**
- Modify: `electron/main.ts`
- Modify: `electron/preload.ts`
- Modify: `src/lib/stream-session-manager.ts`

参考 spec 第 5 节和第 6 节。此阶段独立于 Phase 1-2，可单独实施。

---

## Phase 4: 清理（后续）

### Task 9: 移除 renderer 侧 idle 检查 + 旧 streamForClient 路径

- 移除 `stream-session-manager.ts` 第 79-86 行的 idleCheckTimer（已迁移到 registry）
- 清理 route.ts 中不再使用的 stream.tee() 相关代码
- 清理 streamForClient 变量

---

## 自审

### Spec 覆盖
- ✅ StreamRegistry（server 侧 stream 归属）→ Task 2
- ✅ snapshot 全量恢复 + 实时推送 → Task 2 (subscribe 原子性) + Task 7 (前端处理)
- ✅ route.ts 解耦 abort → Task 3
- ✅ resume 端点 → Task 5
- ✅ renderer 重连 + 退避 → Task 6
- ✅ idle timeout 迁移 → Task 2 (startIdleCheck)
- ✅ powerSaveBlocker → Task 8 (Phase 3)
- ✅ backgroundThrottling → Task 8 (Phase 3)
- ✅ event-handlers 解耦 browser 依赖 → Task 4

### 类型一致性
- `ServerStreamState` 在 types.ts 定义，stream-registry.ts 和 snapshot.ts 使用
- `StreamCore` 在 stream-blocks.ts 定义，event-handlers.ts 和 registry 使用
- `Subscriber` 在 types.ts 定义，registry 使用
- `getStatus` 返回 `{ active: boolean; phase?: string; startedAt?: number }`，renderer 和 status 端点使用

### 风险点
- `consumeSSEStream` 可能有 browser 依赖（需在 Task 4 确认）
- `createEventHandlers` 的 `StreamCore` 适配可能需要调整（ActiveStream 特有字段如 `_emitRafId`）
- `streamChat` 的 `abortController` 参数传递方式需在 Task 3 仔细处理
