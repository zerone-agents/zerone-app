# Cron Fire Execution Plan — 补全定时任务触发到执行的完整链路

> **创建时间**: 2026-04-16
> **状态**: 待实施
> **影响范围**: Client (AppShell.tsx, useCronScheduler.ts)

---

## 问题诊断

### 当前链路（断点）

```
┌─────────────────────────────────────────────────────────────────────┐
│ Electron Main Process (scheduler.ts)                             │
│  1. 每秒 tick: check()                                       │
│  2. 判断 now >= nextFireAt                                     │
│  3. console.log('[cron] Scheduler: firing task xxx')              │
│  4. onFire(task) 回调                                        │
│     ↓                                                          │
│  5. IPC 发送 'cron:fire' 到 Renderer                          │
│     ↓                                                          │
│  ❌ 断点：Renderer 无人监听此事件                               │
│     - useCronScheduler hook 已定义但从未被 import                 │
│     - task.prompt 永远不会注入到对话中                            │
│     - 用户在终端看到 "fired" 但无实际执行                         │
└─────────────────────────────────────────────────────────────────────┘
```

### 根因

`client/src/hooks/useCronScheduler.ts` 定义了监听逻辑，但**整个项目中没有任何组件 import 它**：

```bash
$ grep -r "import.*useCronScheduler" client/src
# 无结果
```

导致 `cron:fire` IPC 事件虽然被 `preload.ts` 转发到 Renderer，但没有消费者。

---

## 目标链路（修复后）

```
┌─────────────────────────────────────────────────────────────────────┐
│ Electron Main (scheduler.ts)                                     │
│  1. task.fire → onFire(task)                                    │
│     ↓                                                          │
│  2. mainWindow.send('cron:fire', task)                          │
│     ↓                                                          │
┌─────────────────────────────────────────────────────────────────────┐
│ Renderer (preload.ts → cron-client.ts)                            │
│  3. window.electronAPI.cron.onFire(callback)                    │
│     ↓                                                          │
┌─────────────────────────────────────────────────────────────────────┐
│ AppShell (useCronScheduler)                                    │
│  4. 收到 task → 处理逻辑（核心）                               │
│     ├─ 检查 sessionId                                         │
│     │   └─ 无 → 创建新 session → 跳转                           │
│     ├─ 检查是否正在 streaming                                   │
│     │   └─ 是 → 跳过本次触发                                   │
│     ├─ 读取 model / providerId (localStorage)                      │
│     ├─ startStream({                                           │
│         sessionId,                                               │
│         content: task.prompt,                                     │
│         autoTrigger: true,  ← 不保存用户消息                      │
│         model, providerId, mode,                                  │
│       })                                                       │
│     └─ toast({ title: '定时任务已触发', ... })                    │
│     ↓                                                          │
┌─────────────────────────────────────────────────────────────────────┐
│ Backend (/api/chat)                                             │
│  5. 接收 autoTrigger=true → 跳过保存用户消息和标题更新           │
│     ↓                                                          │
│  6. SDK 执行 prompt → 流式返回结果                              │
│     ↓                                                          │
┌─────────────────────────────────────────────────────────────────────┐
│ Renderer (ChatView)                                            │
│  7. 对话流中显示 AI 回复（自动触发的结果）                       │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 改动方案

### 改动清单

| # | 文件 | 操作 | 说明 |
|---|------|------|------|
| 1 | `client/src/components/layout/AppShell.tsx` | **修改** | 接入 `useCronScheduler`，实现 fire → prompt 执行逻辑 |
| 2 | `client/src/hooks/useCronScheduler.ts` | **不变** | 保持现有签名，逻辑全在 AppShell 回调中 |

### 不改动的文件

- `scheduler.ts` — 已完成，无需改动
- `cron-client.ts` — 已完成，无需改动
- `preload.ts` — 已完成，无需改动
- `ChatView.tsx` — 通过 `startStream()` 间接调用，无需改动
- `stream-session-manager.ts` — 通过 `autoTrigger` flag 支持自动触发，无需改动

---

## 详细实现逻辑（AppShell.tsx）

### 核心伪代码

```typescript
// AppShell.tsx

import { useCronScheduler } from '@/hooks/useCronScheduler';
import { startStream } from '@/lib/stream-session-manager';
import { cronToHuman } from '../../../open-agent-sdk-typescript/src/cron/cron';
import { useToast } from '@/hooks/useToast';

function AppShell() {
  const { sessionId, activeStreamingSessions, streamingSessionId } = usePanel();
  const { toast } = useToast();
  const router = useRouter();

  // Cron fire 回调
  const handleCronFire = useCallback(async (task: CronTask) => {
    console.log('[AppShell] Cron task fired:', task.id, task.prompt);

    // 1. 检查/创建 session
    let targetSessionId = sessionId;
    if (!targetSessionId) {
      // 创建新 session
      const res = await fetch('/api/chat/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        console.error('[AppShell] Failed to create session for cron task', task.id);
        return;
      }
      const data = await res.json();
      targetSessionId = data.session.id;
      console.log('[AppShell] Created new session for cron task:', targetSessionId);

      // 跳转到新 session
      router.push(`/chat/${targetSessionId}`);
    }

    // 2. 检查当前 session 是否正在 streaming
    if (streamingSessionId === targetSessionId || activeStreamingSessions.has(targetSessionId)) {
      console.warn('[AppShell] Session busy, skipping cron task:', task.id);
      return;
    }

    // 3. 从 localStorage 读取 model / providerId（与 ChatView 一致）
    const model = localStorage.getItem('yione:last-model') || 'sonnet';
    const providerId = localStorage.getItem('yione:last-provider-id') || '';

    // 4. 执行 prompt
    startStream({
      sessionId: targetSessionId,
      content: task.prompt,
      mode: 'code',
      model,
      providerId,
      autoTrigger: true,  ← 关键：后端跳过保存用户消息
    });

    // 5. Toast 通知
    toast({
      title: '定时任务已触发',
      description: `${cronToHuman(task.cron)}: ${task.prompt.slice(0, 50)}${task.prompt.length > 50 ? '...' : ''}`,
    });
  }, [sessionId, streamingSessionId, activeStreamingSessions, router, toast]);

  // 注册 useCronScheduler
  useCronScheduler(handleCronFire);
}
```

---

## 边界处理策略

### 场景 1：无活跃 Session

**处理**：自动创建新 session 并跳转

```typescript
if (!sessionId) {
  const res = await fetch('/api/chat/sessions', { method: 'POST', ... });
  const newSessionId = res.data.session.id;
  router.push(`/chat/${newSessionId}`);
  targetSessionId = newSessionId;
}
```

---

### 场景 2：Session 正在 Streaming

**处理**：跳过本次触发，不排队

```typescript
if (activeStreamingSessions.has(targetSessionId)) {
  console.warn('[AppShell] Session busy, skipping cron task');
  return;  // 不执行，等下一个 cron 周期
}
```

**理由**：
- 避免打断当前用户对话
- 排队实现复杂度高（需要全局任务队列管理）
- 跳过对 cron 来说是可接受的（如每5分钟一次的任务，下次5分钟后会再触发）

---

### 场景 3：Model / Provider 未知

**处理**：使用默认值

```typescript
const model = localStorage.getItem('yione:last-model') || 'sonnet';
const providerId = localStorage.getItem('yione:last-provider-id') || '';
```

---

### 场景 4：多窗口重复触发

**处理**：Main Process 已通过 `inFlight` set 防止（scheduler.ts:22）

```typescript
private readonly inFlight = new Set<string>();

// process() 中
if (this.inFlight.has(task.id)) return;
this.inFlight.add(task.id);
try {
  await this.options.onFire(task);
} finally {
  this.inFlight.delete(task.id);
}
```

每个任务同一时间只会被一个窗口触发。

---

### 场景 5：应用最小化到托盘

**处理**：Main Process 仍在运行，触发正常

- Scheduler tick 持续运行
- Renderer 的 `startStream()` 调用 `/api/chat`（localhost fetch）不受窗口状态影响
- Toast 会显示但用户可能看不到（最小化状态下）
- 用户恢复窗口后能看到对话历史中的 AI 回复

---

### 场景 6：AutoTrigger 行为

**后端处理**：`autoTrigger: true` 时

```typescript
// /api/chat route 中
if (body.autoTrigger) {
  // 不保存用户消息到数据库
  // 不更新会话标题
  // 直接执行 prompt 并流式返回结果
}
```

**效果**：
- 对话历史中不显示"用户：xxx"的消息
- 用户感觉是 AI 主动触发的（符合 cron 语义）
- 避免污染对话历史

---

## 实施步骤

### Step 1: 修改 AppShell.tsx

1. 在文件顶部添加 import：
   ```typescript
   import { useCronScheduler } from '@/hooks/useCronScheduler';
   import { startStream } from '@/lib/stream-session-manager';
   import { cronToHuman } from '../../../open-agent-sdk-typescript/src/cron/cron';
   import { useToast } from '@/hooks/useToast';
   ```

2. 在 `AppShell` 函数中：
   - 添加 `const { toast } = useToast();`
   - 添加 `const { sessionId, activeStreamingSessions, streamingSessionId } = usePanel();`
   - 在 `useEffect` 之前定义 `handleCronFire` 回调（参考上面的伪代码）

3. 调用 `useCronScheduler(handleCronFire);`

4. 确保回调依赖项正确（`[sessionId, streamingSessionId, activeStreamingSessions, router, toast]`）

---

### Step 2: 测试验证

#### 测试场景

| # | 场景 | 预期结果 | 验证方式 |
|---|------|----------|----------|
| 1 | Cron 任务触发（有活跃 session） | 对话中显示 AI 回复，Toast 弹出 | 等待触发或手动模拟 IPC 事件 |
| 2 | Cron 任务触发（无 session） | 自动创建 session，跳转，显示 AI 回复 | 清除 localStorage 中的 session |
| 3 | Session 正在 streaming 时触发 | 跳过本次，不打断当前对话 | 触发 cron 时手动发消息到对话 |
| 4 | Model/provider 为空时 | 使用默认值 `sonnet` / `''` 执行 | 清除 localStorage 中的 model/provider |
| 5 | 多窗口同时运行 | 任务只触发一次，不重复 | 打开两个窗口观察 |
| 6 | 应用最小化到托盘 | 触发正常，恢复窗口能看到回复 | 最小化应用，等待触发 |

#### 模拟测试方式

在浏览器控制台手动触发 `cron:fire` 事件：

```javascript
window.dispatchEvent(new CustomEvent('cron:fire', {
  detail: {
    id: 'test-123',
    cron: '*/5 * * * *',
    prompt: '测试定时任务：检查部署状态',
    createdAt: Date.now(),
    recurring: true,
  }
}));
```

---

## 风险与缓解

| 风险 | 影响 | 缓解措施 |
|------|------|----------|
| session 创建失败 | 任务无法执行 | catch 错误，console.error，不影响其他任务 |
| startStream 失败 | 任务无法执行 | try-catch 包裹，错误不阻塞后续 ticks |
| toast 报错 | 任务正常执行但无通知 | toast 包裹在 try-catch 中 |
| autoTrigger 未生效 | 对话历史出现多余用户消息 | 后端确保 `autoTrigger=true` 时跳过保存 |

---

## 后续优化（可选）

### 优化 1：任务排队

当前跳过 busy session，可改为排队：

```typescript
// 全局任务队列
const cronTaskQueue: Array<{ task: CronTask, timestamp: number }> = [];

// session 空闲时自动触发
useEffect(() => {
  if (!activeStreamingSessions.has(sessionId) && cronTaskQueue.length > 0) {
    const next = cronTaskQueue.shift();
    handleCronFire(next.task);
  }
}, [activeStreamingSessions, sessionId]);
```

### 优化 2：任务历史记录

记录 cron 执行历史，供用户查看：

```typescript
interface CronExecutionLog {
  taskId: string;
  prompt: string;
  firedAt: number;
  success: boolean;
  error?: string;
}
```

### 优化 3：任务执行超时检测

防止 cron prompt 执行卡死：

```typescript
const CRON_EXECUTION_TIMEOUT_MS = 5 * 60 * 1000; // 5分钟

setTimeout(() => {
  const snap = getSnapshot(sessionId);
  if (snap?.phase === 'active') {
    stopStream(sessionId);
    console.error('[cron] Task execution timeout:', task.id);
  }
}, CRON_EXECUTION_TIMEOUT_MS);
```

---

## 验收标准

- [ ] Cron 任务触发后，prompt 正确注入到对话并执行
- [ ] 执行结果在对话中正常显示（流式）
- [ ] Toast 通知正确弹出，显示任务描述和 prompt 片段
- [ ] 无 session 时自动创建新 session 并跳转
- [ ] Session busy 时正确跳过，不打断当前对话
- [ ] 不产生多余的"用户消息"（autoTrigger 生效）
- [ ] 终端日志清晰：`[AppShell] Cron task fired: xxx`
- [ ] 无 console.error 或异常抛出

---

## 参考资料

- `cron设计方案.md` — 完整设计文档
- `client/src/hooks/useCronScheduler.ts` — 监听 hook 定义
- `client/src/lib/stream-session-manager.ts` — startStream API
- `client/src/components/layout/AppShell.tsx` — 修改目标文件
- `client/electron/cron/scheduler.ts` — 调度引擎
- `open-agent-sdk-typescript/src/cron/cron.ts` — cronToHuman 工具
