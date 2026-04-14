# Smart Permission Policy Design

## 背景

当前系统对所有工具调用统一拦截，每次都需要用户手动确认。用户体验不佳：
- 低风险操作（如 Read、Glob）也被拦截
- 同类操作需要重复确认

## 目标

实现智能权限策略：
1. **高风险工具拦截** — 写入、执行、子agent、定时任务等工具需确认
2. **工作区外路径拦截** — 访问非工作区目录时需确认
3. **Session 级批量批准** — "Allow for session" 后同风险级别工具静默执行

## 风险分类

### 三级分类

| 级别 | 工具 | 说明 |
|------|------|------|
| **高** | Write, Edit, Bash, Agent, CronCreate, RemoteTrigger | 文件修改、命令执行、子agent、定时任务、远程触发 |
| **中** | EnterWorktree, ExitWorktree, TeamCreate, TeamDelete, NotebookEdit, Config, SendMessage | 工作区切换、团队管理、配置修改、消息发送 |
| **低** | Read, Glob, Grep, LSP, Skill, TodoWrite, WebFetch, WebSearch, ListMcpResource, ToolSearch, TaskCreate, TaskList, TaskUpdate, TaskGet, TaskStop, TaskOutput, AskUserQuestion | 只读、查询、技能调用、任务管理 |

### 分类逻辑

```typescript
const TOOL_RISK_LEVELS = {
  high: ['Write', 'Edit', 'Bash', 'Agent', 'CronCreate', 'RemoteTrigger'],
  medium: ['EnterWorktree', 'ExitWorktree', 'TeamCreate', 'TeamDelete', 
           'NotebookEdit', 'Config', 'SendMessage'],
  low: ['Read', 'Glob', 'Grep', 'LSP', 'Skill', 'TodoWrite', 
        'WebFetch', 'WebSearch', ...],
};

function getRiskLevel(toolName: string): 'high' | 'medium' | 'low' {
  if (TOOL_RISK_LEVELS.high.includes(toolName)) return 'high';
  if (TOOL_RISK_LEVELS.medium.includes(toolName)) return 'medium';
  return 'low';
}
```

## 路径检查

### 工作区定义

- **本工作区**：`session.working_directory` 及其所有子目录（递归）
- **工作区外**：其他任何路径

### 检查逻辑

```typescript
function isPathInWorkspace(path: string, workingDir: string): boolean {
  const normalizedPath = path.startsWith('~') 
    ? path.replace('~', os.homedir()) 
    : path;
  const absolutePath = pathIsAbsolute(normalizedPath) 
    ? normalizedPath 
    : pathResolve(workingDir, normalizedPath);
  return absolutePath.startsWith(workingDir);
}
```

### 路径提取

不同工具的路径参数位置：

| 工具 | 路径参数名 |
|------|-----------|
| Read, Write, Edit, Glob, Grep | `file_path` 或 `path` |
| Bash | 命令中的路径（需解析） |
| NotebookEdit | `notebook_path` |
| LSP | `root_path` |

```typescript
function extractPathFromInput(toolName: string, input: unknown): string | null {
  const inp = input as Record<string, unknown>;
  if (inp.file_path) return String(inp.file_path);
  if (inp.path) return String(inp.path);
  if (inp.notebook_path) return String(inp.notebook_path);
  if (inp.root_path) return String(inp.root_path);
  // Bash: 尝试解析命令中的路径（简单匹配）
  if (toolName === 'Bash' && inp.command) {
    const cmd = String(inp.command);
    // 匹配常见路径模式：/xxx, ~/xxx, ./xxx
    const match = cmd.match(/(?:~\/|\.\/|\/)[\w/.-]+/);
    return match ? match[0] : null;
  }
  return null;
}
```

## 拦截规则

### 决策流程

```
Tool 调用 → 
  1. 获取风险级别
  2. 检查路径是否在工作区外
  3. 检查 session 是否已批准该风险级别
  4. 决策：
     - 低风险 + 无路径 → 自动批准
     - 已批准的风险级别 + 无路径 → 自动批准
     - 其他 → 发送 permission_request SSE → 等待用户确认
```

### 拦截条件矩阵

| 风险级别 | 路径在工作区内 | 路径在工作区外 | Session 已批准 |
|----------|----------------|----------------|----------------|
| 低 | ✅ 自动批准 | ⚠️ 需确认 | ✅ 自动批准 |
| 中 | ⚠️ 需确认 | ⚠️ 需确认 | ✅ 自动批准 |
| 高 | ⚠️ 需确认 | ⚠️ 需确认 | ✅ 自动批准 |

**注意**：工作区外路径始终需要确认，即使 session 已批准该风险级别。

## Session 批准状态

### 存储方式

使用 `globalThis` 确保跨模块共享：

```typescript
class SessionApprovedRegistry {
  private getKey(sessionId: string): string {
    return `__session_approved_${sessionId}__`;
  }
  
  get(sessionId: string): Set<'high' | 'medium' | 'low'> {
    const key = this.getKey(sessionId);
    if (!globalThis[key]) {
      globalThis[key] = new Set<'high' | 'medium' | 'low'>();
    }
    return globalThis[key] as Set<'high' | 'medium' | 'low'>;
  }
  
  approve(sessionId: string, riskLevel: 'high' | 'medium' | 'low'): void {
    this.get(sessionId).add(riskLevel);
  }
  
  clear(sessionId: string): void {
    const key = this.getKey(sessionId);
    globalThis[key] = undefined;
  }
  
  isApproved(sessionId: string, riskLevel: 'high' | 'medium' | 'low'): boolean {
    return this.get(sessionId).has(riskLevel);
  }
}
```

### 生命周期

- **创建**：会话开始时创建空 Set
- **更新**：用户选择 "Allow for session" 时添加对应风险级别
- **清除**：会话结束或用户点击 Stop 时清除

## 用户确认 UI

### 选项

- **Deny** — 拒绝执行
- **Allow Once** — 仅本次允许
- **Allow for session** — 本次会话中同风险级别工具自动批准

### 提示信息

- 高风险工具：显示工具名和参数
- 工作区外路径：顶部标注 "⚠️ Path outside workspace: {path}"
- 风险级别：显示风险级别标签（高/中/低）

### PermissionPrompt.tsx 改动

```tsx
// 新增风险级别显示
{riskLevel === 'high' && (
  <span className="text-status-error-foreground">High risk</span>
)}
{riskLevel === 'medium' && (
  <span className="text-status-warning-foreground">Medium risk</span>
)}

// 新增路径提示
{pathOutside && (
  <div className="text-status-warning-foreground">
    ⚠️ Path outside workspace: {pathOutside.path}
  </div>
)}

// Allow for session 按钮（仅非低风险时显示）
{riskLevel !== 'low' && (
  <Button onClick={() => onPermissionResponse('allow_session')}>
    Allow for session
  </Button>
)}
```

## 模块架构

### 新增文件

```
src/lib/permission-policy.ts  ← 核心逻辑模块
```

### 模块职责

| 模块 | 职责 |
|------|------|
| `permission-policy.ts` | 风险分类、路径检查、session 批准状态管理、canUseTool handler |
| `permission-registry.ts` | 等待机制（Promise 注册/解除）、超时处理（保持不变） |
| `agent-client.ts` | 调用 createCanUseToolHandler，传递上下文参数（简化） |
| `PermissionPrompt.tsx` | UI 展示，处理用户选择（小幅改动） |

### permission-policy.ts 导出

```typescript
// 常量
export const TOOL_RISK_LEVELS: Record<'high' | 'medium' | 'low', string[]>;

// 工具函数
export function getRiskLevel(toolName: string): 'high' | 'medium' | 'low';
export function isPathInWorkspace(path: string, workingDir: string): boolean;
export function extractPathFromInput(toolName: string, input: unknown): string | null;

// Session 状态管理
export class SessionApprovedRegistry;

// 核心：创建 canUseTool handler
export function createCanUseToolHandler(options: {
  sessionId: string;
  workingDir: string;
  sendSSE: (event: PermissionRequestEvent) => void;
  abortSignal?: AbortSignal;
}): (tool: Tool, input: unknown) => Promise<CanUseToolResult>;
```

### agent-client.ts 改动

```typescript
// 改动前（~60 行内联逻辑）
agentOptions.canUseTool = async (tool, input) => {
  const toolName = tool.name;
  const permissionRequestId = `perm-${Date.now()}-...`;
  // ... 大量内联逻辑
};

// 改动后（~5 行）
import { createCanUseToolHandler } from './permission-policy';

agentOptions.canUseTool = createCanUseToolHandler({
  sessionId,
  workingDir: resolvedWorkingDirectory.path,
  sendSSE: (event) => controller.enqueue(formatSSE({ type: 'permission_request', data: JSON.stringify(event) })),
  abortSignal: abortController?.signal,
});
```

## 数据流

```
用户发送消息
    ↓
POST /api/chat/route.ts
    ↓
streamChat() → createAgent()
    ↓
Agent 调用工具 → canUseTool() 被触发
    ↓
permission-policy.ts:
  1. getRiskLevel(toolName)
  2. extractPathFromInput(input) → isPathInWorkspace(path)
  3. SessionApprovedRegistry.isApproved(riskLevel)
  4. 决策：
     - 自动批准 → return { behavior: 'allow' }
     - 需确认 → sendSSE(permission_request) → registerPendingPermission()
    ↓
前端 PermissionPrompt.tsx 收到 SSE
    ↓
用户选择 → POST /api/chat/permission/route.ts
    ↓
resolvePendingPermission() → Promise 解除
    ↓
canUseTool() 返回结果 → Agent 继续执行
```

## 类型定义

```typescript
// src/types/index.ts 新增

interface PermissionRequestEvent {
  permissionRequestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  riskLevel: 'high' | 'medium' | 'low';
  pathOutside?: { path: string; workspace: string };
  // ... 其他字段
}

type PermissionDecision = 'allow' | 'allow_session' | 'deny';

interface PermissionResponseRequest {
  permissionRequestId: string;
  decision: {
    behavior: PermissionDecision;
    updatedInput?: Record<string, unknown>;
    message?: string;
  };
}
```

## 测试策略

### 单元测试

- `getRiskLevel()` — 测试所有工具的分类
- `isPathInWorkspace()` — 测试各种路径格式（~, ./, /, 相对路径）
- `extractPathFromInput()` — 测试各工具的路径提取
- `SessionApprovedRegistry` — 测试状态管理

### 集成测试

- 高风险工具 → 确认 UI 显示
- Allow for session → 后续同类工具自动批准
- 工作区外路径 → 确认 UI 显示路径提示

## 成功标准

1. 低风险工具无需确认，直接执行
2. 高/中风险工具显示确认 UI
3. "Allow for session" 后同风险级别工具静默执行
4. 工作区外路径访问时显示路径提示
5. Session 结束后批准状态清除
6. 单元测试覆盖核心逻辑