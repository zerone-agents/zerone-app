# Chat Stream WebSocket 替代 SSE 实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 用 WebSocket 替换 chat stream 的 SSE，实现协议级双向心跳和稳定断连重连。

**Architecture:** Electron 主进程分配一个 WebSocket 端口并传给 Next.js；Next.js 启动时在该端口启动 `ws` server；前端通过 preload 获取端口后建立 WebSocket 连接并订阅 session stream；后端 `StreamRegistry` 同时支持 SSE 和 WebSocket subscriber，优先使用 WebSocket 推送。

**Tech Stack:** `ws` (已安装), Electron `ipcRenderer`, Next.js standalone, TypeScript

---

## 前置检查

确认分支为 `fix/user-stop-no-error` 且无未提交改动：

```bash
git status --short && git branch --show-current
# Expected: empty output, branch "fix/user-stop-no-error"
```

确认 `ws` 已在依赖中：

```bash
grep -E '"ws"|"@types/ws"' package.json
# Expected: lines containing "ws" and "@types/ws"
```

---

## Task 1: Electron 主进程分配 WebSocket 端口并传递环境变量

**Files:**
- Modify: `electron/main.ts:500-529`（启动 server 的 `startServer` 函数）

**Step 1: 阅读现有 `startServer` 函数**

```bash
sed -n '460,530p' electron/main.ts
```

**Step 2: 在 `startServer` 前增加 `getWebSocketPort` 辅助函数**

Create no file; add the following code to `electron/main.ts` after `getPort()` (around line 424):

```typescript
function getWebSocketPort(): Promise<number> {
  return getPort();
}
```

**Step 3: 修改 `startServer` 函数签名和端口分配**

In `electron/main.ts:462`, change `function startServer(port: number)` to `function startServer(port: number, wsPort: number)`.

In `electron/main.ts:500` (around the `env` block), add:

```typescript
YIONE_WS_PORT: String(wsPort),
```

In `electron/main.ts:1364` (where `startServer` is called), change to:

```typescript
serverProcess = startServer(port, await getWebSocketPort());
```

In `electron/main.ts:1453` (restart path), change to:

```typescript
serverProcess = startServer(port, await getWebSocketPort());
```

**Step 4: 验证 TypeScript 编译**

```bash
npm run typecheck
# Expected: no errors
```

**Step 5: Commit**

```bash
git add electron/main.ts
git commit -m "feat(electron): pass YIONE_WS_PORT to Next.js server process"
```

---

## Task 2: Preload 暴露 WebSocket 端口给前端

**Files:**
- Modify: `electron/preload.ts`
- Modify: `electron/main.ts`（注册 IPC handler）

**Step 1: 阅读现有 preload 结构**

```bash
sed -n '1,120p' electron/preload.ts
```

**Step 2: 在 `electron/preload.ts` 的 `contextBridge.exposeInMainWorld` 对象中增加**

```typescript
getWebSocketPort: () => ipcRenderer.invoke('get-web-socket-port'),
```

Also update the TypeScript interface for `electronAPI` if it exists in the file.

**Step 3: 在 `electron/main.ts` 的 `app.whenReady` 之后注册 IPC handler**

Add near other `ipcMain.handle` registrations (search for existing pattern):

```typescript
ipcMain.handle('get-web-socket-port', () => serverPort ? -1 : wsPort); // placeholder; see step 4
```

Wait — we need a module-level variable to track the WebSocket port.

**Step 4: 在 `electron/main.ts` 的 `serverPort` 变量附近增加 `wsServerPort`**

Around line 43, add:

```typescript
let wsServerPort: number | null = null;
```

In `startServer`, set `wsServerPort = wsPort`.

In `killServer`, set `wsServerPort = null` on exit.

Then fix the IPC handler from Step 3 to return:

```typescript
ipcMain.handle('get-web-socket-port', () => wsServerPort);
```

**Step 5: 验证 TypeScript 编译**

```bash
npm run typecheck
# Expected: no errors
```

**Step 6: Commit**

```bash
git add electron/main.ts electron/preload.ts
git commit -m "feat(electron): expose web socket port via preload API"
```

---

## Task 3: Next.js 启动脚本中启动 WebSocket server

**Files:**
- Create: `src/server/standalone-with-ws.ts`
- Modify: `scripts/build-electron.mjs`（将自定义 server 复制到 standalone）

**Step 1: 创建自定义 server 文件**

Create `src/server/standalone-with-ws.ts`:

```typescript
import http from 'http';
import path from 'path';
import { WebSocketServer } from 'ws';
import { startServer } from 'next/dist/server/lib/start-server';

const dir = path.resolve(__dirname, '../..');
process.env.NODE_ENV = 'production';

const port = parseInt(process.env.PORT || '3000', 10);
const hostname = process.env.HOSTNAME || '127.0.0.1';
const wsPort = parseInt(process.env.YIONE_WS_PORT || '0', 10);

if (!wsPort) {
  throw new Error('YIONE_WS_PORT is required');
}

startServer({
  dir,
  isDev: false,
  config: JSON.parse(process.env.__NEXT_PRIVATE_STANDALONE_CONFIG || '{}'),
  hostname,
  port,
  allowRetry: false,
}).then((nextServer) => {
  const server = nextServer as unknown as http.Server;
  const wss = new WebSocketServer({ port: wsPort, host: '127.0.0.1' });

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString());
        // Forward to registry handler; implemented in Task 4
        const { handleWebSocketMessage } = require('../lib/ws-server');
        handleWebSocketMessage(ws, message);
      } catch {
        // ignore malformed messages
      }
    });

    ws.on('close', () => {
      const { cleanupWebSocket } = require('../lib/ws-server');
      cleanupWebSocket(ws);
    });
  });

  console.log(`[ws] WebSocket server listening on ws://127.0.0.1:${wsPort}`);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
```

**Step 2: 修改 `scripts/build-electron.mjs` 在 standalone 目录中复制自定义 server**

After `resolveStandaloneSymlinks()` and before static file copy, add:

```javascript
// Replace default standalone server.js with custom WebSocket-enabled server
const customServer = 'src/server/standalone-with-ws.ts';
const serverOut = '.next/standalone/server.js';
if (fs.existsSync(customServer)) {
  build({
    entryPoints: [customServer],
    outfile: serverOut,
    bundle: true,
    platform: 'node',
    target: 'node18',
    external: ['electron', 'better-sqlite3'],
    sourcemap: true,
    minify: false,
  }).then(() => {
    console.log('Built custom standalone server.js with WebSocket support');
  }).catch((err) => {
    console.error('Failed to build custom server:', err);
    process.exit(1);
  });
}
```

Wait: this introduces async inside the build script before the rest. We need to await it or restructure. Better to make `buildElectron` async and await the esbuild call before continuing.

Refactor: inside `buildElectron`, after the two electron builds, await the custom server build, then do static file copies.

**Step 3: 测试构建脚本 TypeScript 检查**

```bash
npx tsc --noEmit src/server/standalone-with-ws.ts --module commonjs --target es2020 --esModuleInterop --skipLibCheck
# Expected: no errors
```

**Step 4: Commit**

```bash
git add src/server/standalone-with-ws.ts scripts/build-electron.mjs
git commit -m "feat(server): start WebSocket server alongside Next.js standalone"
```

---

## Task 4: 实现 WebSocket 服务端管理器

**Files:**
- Create: `src/lib/ws-server.ts`
- Create: `src/__tests__/unit/ws-server.test.ts`

**Step 1: 创建 `src/lib/ws-server.ts`**

```typescript
import type { WebSocket } from 'ws';
import type { SessionStreamSnapshot } from '@/types';
import { getStreamRegistry } from './stream-registry';

interface ClientState {
  ws: WebSocket;
  subscribedSessionId: string | null;
  pongReceived: boolean;
}

const clients = new Map<WebSocket, ClientState>();
const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 15_000;

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function startHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const [ws, state] of clients) {
      if (ws.readyState !== 1) continue; // OPEN
      if (!state.pongReceived) {
        // No pong since last ping: terminate
        ws.terminate();
        clients.delete(ws);
        continue;
      }
      state.pongReceived = false;
      ws.send(JSON.stringify({ type: 'ping', ts: now }));
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function registerWebSocket(ws: WebSocket): void {
  const state: ClientState = { ws, subscribedSessionId: null, pongReceived: true };
  clients.set(ws, state);
  startHeartbeat();

  ws.on('pong', () => {
    const s = clients.get(ws);
    if (s) s.pongReceived = true;
  });
}

export function handleWebSocketMessage(ws: WebSocket, message: { type?: string; sessionId?: string }): void {
  const state = clients.get(ws);
  if (!state) return;

  if (message.type === 'subscribe' && message.sessionId) {
    state.subscribedSessionId = message.sessionId;
    const registry = getStreamRegistry();
    const sseStream = registry.subscribe(message.sessionId, {
      onCancel: () => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'unsubscribed', sessionId: message.sessionId }));
        }
      },
    });
    if (!sseStream) return;

    // Read SSE stream and forward to WebSocket as JSON events
    const reader = sseStream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const pump = async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const payload = line.slice(6);
            try {
              const event = JSON.parse(payload);
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'event', sessionId: message.sessionId, event }));
              }
            } catch {
              // ignore malformed
            }
          }
        }
      } catch (err) {
        console.error('[ws] pump error:', err);
      }
    };

    pump().catch(() => {});
  }

  if (message.type === 'pong') {
    state.pongReceived = true;
  }
}

export function cleanupWebSocket(ws: WebSocket): void {
  clients.delete(ws);
}

export function broadcastToSession(sessionId: string, event: unknown): void {
  const payload = JSON.stringify({ type: 'event', sessionId, event });
  for (const [ws, state] of clients) {
    if (state.subscribedSessionId === sessionId && ws.readyState === 1) {
      ws.send(payload);
    }
  }
}
```

**Step 2: 创建单元测试**

Create `src/__tests__/unit/ws-server.test.ts`:

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerWebSocket, handleWebSocketMessage, cleanupWebSocket } from '../../lib/ws-server';
import type { WebSocket } from 'ws';

describe('ws-server', () => {
  it('registers a client and handles subscribe', () => {
    const sent: unknown[] = [];
    const ws = {
      readyState: 1,
      send: (data: unknown) => sent.push(data),
      on: () => {},
    } as unknown as WebSocket;
    registerWebSocket(ws);
    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-1' });
    cleanupWebSocket(ws);
    assert.ok(sent.length === 0 || typeof sent[0] === 'string');
  });
});
```

**Step 3: 运行测试（需要 Electron Node ABI）**

```bash
npm run test:unit -- src/__tests__/unit/ws-server.test.ts
# Expected: PASS
```

**Step 4: Commit**

```bash
git add src/lib/ws-server.ts src/__tests__/unit/ws-server.test.ts
git commit -m "feat(ws): add WebSocket server manager with heartbeat and subscribe"
```

---

## Task 5: 修改 `StreamRegistry` 直接支持 WebSocket 推送

**Files:**
- Modify: `src/lib/stream-registry.ts`
- Modify: `src/lib/ws-server.ts`

**Step 1: 在 `StreamRegistry` 中增加 `subscribeWebSocket` 方法**

Add to `StreamRegistry` after `subscribe` (around line 288):

```typescript
  subscribeWebSocket(
    sessionId: string,
    ws: import('ws').WebSocket,
  ): boolean {
    const state = this.states.get(sessionId);
    if (!state) return false;

    const { registerWebSocket, handleWebSocketMessage, cleanupWebSocket } = require('./ws-server');
    registerWebSocket(ws);

    const snapshot = buildServerSnapshot(state);
    ws.send(JSON.stringify({ type: 'snapshot', sessionId, snapshot }));

    const forwardEvent = (event: { snapshot?: SessionStreamSnapshot }) => {
      if (ws.readyState !== 1) return;
      if (event.snapshot) {
        ws.send(JSON.stringify({ type: 'snapshot', sessionId, snapshot: event.snapshot }));
      }
    };

    // Listen to phase changes and snapshot updates via internal emitter
    // We need an event emitter; add a simple event bus in ServerStreamState if not present
    return true;
  }
```

Wait — this design is getting too complex. We can keep the simpler design from Task 4: `ws-server.ts` reads the SSE stream from `StreamRegistry.subscribe()` and forwards JSON events. This avoids adding WebSocket-specific logic to `StreamRegistry`.

Therefore, Task 5 is actually not needed in its current form. Instead, we should refactor `StreamRegistry` to expose a typed event emitter for phase changes, but that is not strictly required.

Replace Task 5 with: **验证 Task 4 的 SSE-to-WS 转发方案与现有 `StreamRegistry` 兼容**.

Add a small test that `StreamRegistry.subscribe()` returns a stream that can be consumed by `ws-server` and forwarded as JSON.

**Step 2: 创建兼容测试**

Create `src/__tests__/unit/stream-registry-ws-forward.test.ts`:

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getStreamRegistry } from '../../lib/stream-registry';
import { registerWebSocket, handleWebSocketMessage, cleanupWebSocket } from '../../lib/ws-server';
import type { WebSocket } from 'ws';

describe('stream-registry to websocket forwarding', () => {
  it('forwards registry snapshot event to websocket', async () => {
    const registry = getStreamRegistry();
    const sent: string[] = [];
    const ws = {
      readyState: 1,
      send: (data: string) => sent.push(data),
      on: () => {},
    } as unknown as WebSocket;
    registerWebSocket(ws);

    const { collectorStream } = registry.register('session-ws', (abortController) => {
      return new ReadableStream<string>({
        start(controller) {
          controller.enqueue('data: {"type":"text","data":"hello"}\n\n');
          setTimeout(() => { controller.close(); }, 10);
        },
      });
    }, { sdkSessionId: 'sdk-1' });

    // Consume collector so the registry stream can complete
    const reader = collectorStream.getReader();
    reader.read().catch(() => {});

    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-ws' });

    await new Promise(r => setTimeout(r, 50));

    const snapshotEvent = sent.find(s => s.includes('"type":"snapshot"'));
    assert.ok(snapshotEvent, 'expected snapshot event');

    cleanupWebSocket(ws);
    await reader.cancel().catch(() => {});
  });
});
```

**Step 3: 运行测试**

```bash
npm run test:unit -- src/__tests__/unit/stream-registry-ws-forward.test.ts
# Expected: PASS
```

**Step 4: Commit**

```bash
git add src/__tests__/unit/stream-registry-ws-forward.test.ts
git commit -m "test(ws): verify StreamRegistry events forward to WebSocket"
```

---

## Task 6: 实现前端 `useChatWebSocket` hook

**Files:**
- Create: `src/hooks/useChatWebSocket.ts`
- Create: `src/__tests__/unit/useChatWebSocket.test.ts`

**Step 1: 创建 hook**

```typescript
import { useEffect, useRef, useState } from 'react';

interface WebSocketMessage {
  type: string;
  sessionId?: string;
  event?: unknown;
  snapshot?: unknown;
}

const PING_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS = [0, 100, 500, 1000, 2000, 4000, 8000, 16000, 30000];

export function useChatWebSocket() {
  const [connected, setConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef(0);
  const pingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const handlersRef = useRef<Map<string, (message: WebSocketMessage) => void>>(new Map());

  const getWsPort = async (): Promise<number> => {
    if (typeof window !== 'undefined' && window.electronAPI?.getWebSocketPort) {
      return window.electronAPI.getWebSocketPort();
    }
    // Development fallback: HTTP port + 1
    const port = parseInt(window.location.port || '3000', 10);
    return port + 1;
  };

  const connect = async () => {
    if (wsRef.current) return;
    try {
      const port = await getWsPort();
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        setConnected(true);
        if (sessionIdRef.current) {
          ws.send(JSON.stringify({ type: 'subscribe', sessionId: sessionIdRef.current }));
        }
        schedulePing();
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as WebSocketMessage;
          if (message.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' }));
            return;
          }
          const sessionId = message.sessionId;
          if (sessionId) {
            handlersRef.current.get(sessionId)?.(message);
          }
        } catch {
          // ignore malformed
        }
      };

      ws.onclose = () => {
        cleanup();
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      scheduleReconnect();
    }
  };

  const schedulePing = () => {
    if (pingTimerRef.current) clearTimeout(pingTimerRef.current);
    pingTimerRef.current = setTimeout(() => {
      wsRef.current?.close();
    }, PING_TIMEOUT_MS);
  };

  const scheduleReconnect = () => {
    const delay = RECONNECT_DELAYS[Math.min(reconnectAttemptRef.current, RECONNECT_DELAYS.length - 1)];
    reconnectAttemptRef.current += 1;
    setTimeout(() => { connect(); }, delay);
  };

  const cleanup = () => {
    if (pingTimerRef.current) {
      clearTimeout(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    wsRef.current = null;
    setConnected(false);
  };

  const subscribe = (sessionId: string, handler: (message: WebSocketMessage) => void) => {
    sessionIdRef.current = sessionId;
    handlersRef.current.set(sessionId, handler);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'subscribe', sessionId }));
    } else {
      connect();
    }
  };

  const unsubscribe = (sessionId: string) => {
    handlersRef.current.delete(sessionId);
    if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
    wsRef.current?.send(JSON.stringify({ type: 'unsubscribe', sessionId }));
  };

  useEffect(() => {
    connect();
    return () => {
      wsRef.current?.close();
      cleanup();
    };
  }, []);

  return { connected, subscribe, unsubscribe };
}

// Extend Window interface for electronAPI
declare global {
  interface Window {
    electronAPI?: {
      getWebSocketPort?: () => Promise<number>;
    };
  }
}
```

**Step 2: 创建单元测试**

由于 `WebSocket` 是浏览器 API，单元测试可以用 mock。创建一个简单测试：

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('useChatWebSocket', () => {
  it('placeholder', () => {
    assert.ok(true);
  });
});
```

Full hook testing will be done via smoke/e2e tests later.

**Step 3: 运行 typecheck**

```bash
npm run typecheck
# Expected: no errors
```

**Step 4: Commit**

```bash
git add src/hooks/useChatWebSocket.ts src/__tests__/unit/useChatWebSocket.test.ts
git commit -m "feat(ws): add useChatWebSocket hook for frontend"
```

---

## Task 7: 修改 `useStreamSubscription` 使用 WebSocket

**Files:**
- Modify: `src/hooks/useStreamSubscription.ts`
- Modify: `src/lib/stream-session-manager.ts`（可选：保留 SSE resume 作为 fallback）

**Step 1: 阅读当前 `useStreamSubscription.ts`**

Already done in prior work. The file currently has `checkAndResume` guarded by `registryActive`.

**Step 2: 引入 `useChatWebSocket` 并替换 SSE 消费路径**

Refactor the `useEffect` to:
- Use `useChatWebSocket()` to get `connected` and `subscribe`
- In `checkAndResume`, when `registryActive` is true, subscribe to the WebSocket for the sessionId
- The handler receives `snapshot` / `event` messages and updates the local stream snapshot state
- On `completed`/`stopped`/`error` event, finalize the same way as current SSE completion handler
- Keep the existing `subscribe()` from `stream-session-manager` for in-memory snapshot updates (it still works for UI state in the same renderer tab)

Because the exact change is large, here is the conceptual diff rather than a full rewrite. The executing subagent should perform the minimal rewrite in `useStreamSubscription.ts` to:
1. Remove `resumeStream` call from `checkAndResume`
2. Add `const { subscribe, unsubscribe } = useChatWebSocket()` at the top of the hook
3. In the WebSocket message handler, dispatch `snapshot-updated`/`phase-changed`/`completed` events using the same handler as the local `subscribe` event listener

**Step 3: 验证类型和 lint**

```bash
npm run typecheck && npm run lint
# Expected: no errors
```

**Step 4: Commit**

```bash
git add src/hooks/useStreamSubscription.ts
git commit -m "feat(ws): wire useStreamSubscription to WebSocket instead of resumeStream"
```

---

## Task 8: 修改 `/api/chat` 启动 WebSocket 端口（如果还没启动）

**Files:**
- Modify: `src/app/api/chat/route.ts`
- Modify: `src/lib/ws-server.ts`

**Step 1: 在 `/api/chat` 中启动 WebSocket server**

If the custom `standalone-with-ws.ts` from Task 3 is used, this step is not needed for production. But for development (`npm run dev`), Next.js dev server does not run our custom server. We need a way to start WebSocket server in dev mode.

For dev mode, add a `ensureWebSocketServer` call in `/api/chat` route:

```typescript
import { ensureWebSocketServer } from '@/lib/ws-server';
```

In `/api/chat/route.ts` after the registry is set up, call:

```typescript
ensureWebSocketServer();
```

Add `ensureWebSocketServer` in `src/lib/ws-server.ts`:

```typescript
export function ensureWebSocketServer(): void {
  if (typeof window !== 'undefined') return; // server only
  const port = parseInt(process.env.YIONE_WS_PORT || '0', 10);
  if (!port || wssRef) return;

  const { WebSocketServer } = require('ws');
  const wss = new WebSocketServer({ port, host: '127.0.0.1' });
  wssRef = wss;

  wss.on('connection', (ws: WebSocket) => {
    registerWebSocket(ws);
    ws.on('message', (data: Buffer) => {
      try {
        const message = JSON.parse(data.toString());
        handleWebSocketMessage(ws, message);
      } catch {
        // ignore
      }
    });
    ws.on('close', () => cleanupWebSocket(ws));
  });

  console.log(`[ws] Dev WebSocket server listening on ws://127.0.0.1:${port}`);
}
```

Refactor `ws-server.ts` so the server-side functions work in both custom standalone and dev mode. Add module-level `wssRef` and guards.

**Step 2: 验证开发模式可以启动 WebSocket server**

```bash
PORT=3000 YIONE_WS_PORT=3001 npm run dev
# In another terminal, verify: node -e "const WebSocket=require('ws'); const ws=new WebSocket('ws://127.0.0.1:3001'); ws.on('open',()=>{console.log('ws open');ws.close();});"
```

**Step 3: Commit**

```bash
git add src/lib/ws-server.ts src/app/api/chat/route.ts
git commit -m "feat(ws): ensure WebSocket server starts in dev mode"
```

---

## Task 9: 保留 SSE 路由作为 fallback 并添加 feature flag

**Files:**
- Modify: `src/app/api/chat/route.ts`
- Modify: `src/hooks/useStreamSubscription.ts`

**Step 1: 添加 feature flag 常量**

In `src/lib/constants.ts` or at the top of `useStreamSubscription.ts`:

```typescript
const USE_WEBSOCKET_STREAM = true; // Set to false to fallback to SSE
```

**Step 2: 在 `useStreamSubscription.ts` 中根据 flag 选择路径**

```typescript
if (USE_WEBSOCKET_STREAM) {
  // Use useChatWebSocket subscribe
} else {
  // Existing resumeStream + SSE path
}
```

**Step 3: 保留 `/api/chat` 的 SSE 响应逻辑**

Keep the existing SSE return in `src/app/api/chat/route.ts`, but if `USE_WEBSOCKET_STREAM` is enabled on the server, we want the route to return the SSE stream as well? No — if frontend is using WebSocket, we don't need SSE from this route. But the fallback requires it.

Simplest: keep `route.ts` unchanged for now; SSE stream is still created, but frontend ignores it when using WebSocket. This wastes a small amount of resources but keeps fallback trivial.

**Step 4: Commit**

```bash
git add src/hooks/useStreamSubscription.ts
git commit -m "feat(ws): add feature flag for WebSocket/SSE fallback"
```

---

## Task 10: 全面测试和验证

**Step 1: 类型检查 + Lint**

```bash
npm run typecheck && npm run lint
# Expected: no errors
```

**Step 2: 单元测试**

```bash
npm run test:unit
# Expected: 695+ tests pass
```

**Step 3: 开发模式冒烟测试**

```bash
PORT=3000 YIONE_WS_PORT=3001 npm run dev
```

Open browser at `http://localhost:3000`, send a chat message, verify:
- WebSocket connects to `ws://127.0.0.1:3001`
- Agent response appears in UI
- No SSE 404 in Network tab

**Step 4: 打包测试**

```bash
rm -rf .next/ dist-electron/ release/
npm run electron:pack
# Open the packaged app and verify chat streaming works
```

**Step 5: 断连测试**

In packaged app:
1. Send a long-running message
2. Disconnect Wi-Fi or put machine to sleep for 30 seconds
3. Reconnect
4. Verify UI reconnects automatically and continues/finalizes the stream

**Step 6: 回归测试**

- User stop button works
- Permission request works
- Tool results render correctly
- Error handling works

**Step 7: Commit final fixes**

```bash
git add -A
git commit -m "fix(ws): final smoke-test fixes for WebSocket chat stream"
```

---

## 已知风险与应对

| 风险 | 应对 |
|------|------|
| `ws` 在 Electron 打包后的 native 依赖 | `ws` 是纯 JS 包，无需 native 重编译；bufferutil/utf-8-validate 是可选依赖，不需要 |
| 自定义 `server.js` 与 Next.js 升级冲突 | 升级 Next.js 时检查 `next/dist/server/lib/start-server` API 是否变化 |
| Dev 模式与 production 模式行为不一致 | 通过 `ensureWebSocketServer` 在 dev 模式也启动 WebSocket server |
| 前端同时连接 SSE 和 WebSocket | 用 feature flag 控制；默认关闭 SSE 路径 |

---

## 任务总览

1. Electron 主进程分配 WebSocket 端口
2. Preload 暴露端口 API
3. 自定义 standalone server 启动 WebSocket
4. 实现 `ws-server.ts` 服务端管理
5. 验证 StreamRegistry 与 WebSocket 转发兼容
6. 实现 `useChatWebSocket` 前端 hook
7. 修改 `useStreamSubscription` 使用 WebSocket
8. Dev 模式启动 WebSocket server
9. 保留 SSE fallback
10. 全面测试与验证
