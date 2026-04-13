# 移除消耗金额统计功能实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完全移除消耗金额(cost_usd)统计功能，包括UI显示、数据提取、类型定义和历史数据清理

**Architecture:** 三阶段渐进式移除 - 先移除UI和数据处理（用户无感知），再移除类型定义（类型安全），最后清理历史数据（空间优化）

**Tech Stack:** TypeScript, React, SQLite (better-sqlite3)

---

## 文件结构规划

### 需修改的文件
- `src/components/chat/MessageItem.tsx` - 移除金额UI显示
- `src/lib/agent-client.ts` - 移除cost数据提取逻辑
- `src/types/index.ts` - 移除cost_usd类型定义
- `src/lib/db.ts` - 添加历史数据清理函数
- `src/__tests__/unit/timezone-boundaries.test.ts` - 移除测试数据中的cost字段
- `src/__tests__/unit/message-input-interactions.test.ts` - 更新测试描述

### 需创建的文件
- 无新文件创建

---

## 阶段1: 移除UI显示和数据提取

### Task 1.1: 移除MessageItem中的金额显示

**Files:**
- Modify: `src/components/chat/MessageItem.tsx:184-200`

**Context:** TokenUsageDisplay组件当前显示token数量和金额（如"15000 tokens · $0.0012"），需要移除金额部分。

- [ ] **Step 1: 移除costStr变量定义**

在 `src/components/chat/MessageItem.tsx` 的 `TokenUsageDisplay` 函数中，移除第186-188行的 `costStr` 变量定义：

```typescript
// 删除这三行:
const costStr = usage.cost_usd !== undefined && usage.cost_usd !== null
  ? ` · $${usage.cost_usd.toFixed(4)}`
  : '';
```

- [ ] **Step 2: 更新主显示文本**

修改第192行，移除 `{costStr}` 引用：

```typescript
// 修改前:
<span>{totalTokens.toLocaleString()} tokens{costStr}</span>

// 修改后:
<span>{totalTokens.toLocaleString()} tokens</span>
```

- [ ] **Step 3: 更新tooltip显示文本**

修改第196行，移除 `{costStr}` 引用：

```typescript
// 修改前:
{usage.cache_read_input_tokens ? ` · Cache: ${usage.cache_read_input_tokens.toLocaleString()}` : ''}
{costStr}

// 修改后:
{usage.cache_read_input_tokens ? ` · Cache: ${usage.cache_read_input_tokens.toLocaleString()}` : ''}
```

- [ ] **Step 4: 验证修改**

运行类型检查确保没有类型错误：

```bash
npm run typecheck
```

预期：通过，无错误

- [ ] **Step 5: 提交修改**

```bash
git add src/components/chat/MessageItem.tsx
git commit -m "refactor(message): remove cost_usd display from TokenUsageDisplay

Remove dollar amount display from message token usage component.
Simplifies to show only token count and cache statistics."
```

---

### Task 1.2: 移除agent-client中的cost数据提取

**Files:**
- Modify: `src/lib/agent-client.ts:110-119`

**Context:** extractTokenUsage函数从SDK消息提取token使用数据，当前包含cost_usd字段提取。

- [ ] **Step 1: 移除cost_usd字段提取**

修改 `src/lib/agent-client.ts` 的 `extractTokenUsage` 函数，移除第117行：

```typescript
// 删除这一行:
cost_usd: 'total_cost_usd' in msg ? msg.total_cost_usd : undefined,
```

完整的修改后函数：

```typescript
function extractTokenUsage(msg: SDKResultMessage): TokenUsage | null {
  if (!msg.usage) return null;
  return {
    input_tokens: msg.usage.input_tokens,
    output_tokens: msg.usage.output_tokens,
    cache_read_input_tokens: msg.usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: msg.usage.cache_creation_input_tokens ?? 0,
  };
}
```

- [ ] **Step 2: 运行类型检查**

```bash
npm run typecheck
```

预期：有类型错误（TokenUsage接口还包含cost_usd字段），这是预期的，将在阶段2修复

- [ ] **Step 3: 提交修改**

```bash
git add src/lib/agent-client.ts
git commit -m "refactor(agent-client): remove cost_usd extraction logic

Stop extracting total_cost_usd from SDK messages.
Type error will be resolved in phase 2 type definition removal."
```

---

### Task 1.3: 更新测试文件中的cost数据

**Files:**
- Modify: `src/__tests__/unit/timezone-boundaries.test.ts:341-447`
- Modify: `src/__tests__/unit/message-input-interactions.test.ts:29`

**Context:** 测试数据中包含cost_usd字段，需要移除以避免误导性测试。

- [ ] **Step 1: 移除timezone-boundaries.test.ts中的cost_usd字段**

找到所有测试数据中的cost_usd字段并移除：

位置1 - 第346行附近：
```typescript
// 修改前:
JSON.stringify({ input_tokens: 100, output_tokens: 50, cost_usd: 0.001 })

// 修改后:
JSON.stringify({ input_tokens: 100, output_tokens: 50 })
```

位置2 - 第356行附近：
```typescript
// 修改前:
JSON.stringify({ input_tokens: 200, output_tokens: 100, cost_usd: 0.002 })

// 修改后:
JSON.stringify({ input_tokens: 200, output_tokens: 100 })
```

位置3 - 第393行附近：
```typescript
// 修改前:
JSON.stringify({ input_tokens: 500, output_tokens: 250, cost_usd: 0.005 })

// 修改后:
JSON.stringify({ input_tokens: 500, output_tokens: 250 })
```

位置4 - 第436行附近：
```typescript
// 修改前:
JSON.stringify({ input_tokens: 100, output_tokens: 50, cost_usd: 0.001 })

// 修改后:
JSON.stringify({ input_tokens: 100, output_tokens: 50 })
```

位置5 - 第447行附近：
```typescript
// 修改前:
JSON.stringify({ input_tokens: 200, output_tokens: 100, cost_usd: 0.002 })

// 修改后:
JSON.stringify({ input_tokens: 200, output_tokens: 100 })
```

- [ ] **Step 2: 运行单元测试**

```bash
npm run test:unit
```

预期：通过（这些测试不依赖cost_usd字段）

- [ ] **Step 3: 提交修改**

```bash
git add src/__tests__/unit/timezone-boundaries.test.ts
git commit -m "test: remove cost_usd from timezone test data

Remove cost_usd field from test message token_usage JSON strings.
Tests don't depend on cost tracking functionality."
```

---

### Task 1.4: 阶段1完整验证

- [ ] **Step 1: 运行完整测试套件**

```bash
npm run test
```

预期：typecheck失败（预期的），unit tests通过

- [ ] **Step 2: 手动验证UI**

启动开发服务器：
```bash
npm run dev
```

在浏览器中访问 http://localhost:3000，创建新会话并发送消息，验证：
- 消息下方token统计不显示金额
- tooltip不显示金额
- token数量和cache统计正常显示

预期：金额不再显示，token统计正常

---

## 阶段2: 移除类型定义

### Task 2.1: 从TokenUsage接口移除cost_usd字段

**Files:**
- Modify: `src/types/index.ts:303`

**Context:** TokenUsage接口定义了token使用数据的结构，当前包含可选的cost_usd字段。

- [ ] **Step 1: 移除cost_usd字段定义**

修改 `src/types/index.ts` 第303行，删除整行：

```typescript
// 删除这一行:
cost_usd?: number;
```

修改后的TokenUsage接口：

```typescript
export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}
```

- [ ] **Step 2: 运行类型检查**

```bash
npm run typecheck
```

预期：通过，无类型错误

- [ ] **Step 3: 运行完整测试**

```bash
npm run test
```

预期：全部通过

- [ ] **Step 4: 提交修改**

```bash
git add src/types/index.ts
git commit -m "refactor(types): remove cost_usd from TokenUsage interface

Remove optional cost_usd field from TokenUsage type definition.
Completes type-level removal of cost tracking functionality."
```

---

### Task 2.2: 验证所有cost相关代码已移除

- [ ] **Step 1: 搜索cost相关代码引用**

运行grep确认没有遗漏的生产代码引用：

```bash
grep -r "cost_usd\|total_cost" src/ --include="*.ts" --include="*.tsx" --exclude-dir="__tests__"
```

预期：无结果（测试文件中的引用已处理）

- [ ] **Step 2: 运行完整测试套件**

```bash
npm run test
```

预期：全部通过

- [ ] **Step 3: 运行冒烟测试（可选）**

如果需要更全面的验证：

```bash
npm run test:smoke
```

预期：通过

---

## 阶段3: 清理数据库数据

### Task 3.1: 添加数据库清理函数

**Files:**
- Modify: `src/lib/db.ts` (新增函数)

**Context:** 需要清理messages表中token_usage字段包含的cost_usd数据。

- [ ] **Step 1: 在db.ts末尾添加清理函数**

在 `src/lib/db.ts` 文件末尾添加以下函数：

```typescript
// ==========================================
// Token Usage Cleanup
// ==========================================

/**
 * Remove cost_usd field from historical token_usage data.
 * Returns count of updated records.
 */
export function cleanupCostUsdField(): number {
  const db = getDb();
  
  // Find messages with token_usage containing cost_usd
  const rows = db.prepare(`
    SELECT id, token_usage
    FROM messages
    WHERE token_usage IS NOT NULL
      AND json_valid(token_usage) = 1
      AND json_extract(token_usage, '$.cost_usd') IS NOT NULL
  `).all() as Array<{ id: string; token_usage: string }>;
  
  let updatedCount = 0;
  
  for (const row of rows) {
    try {
      const usage = JSON.parse(row.token_usage);
      delete usage.cost_usd;
      const cleaned = JSON.stringify(usage);
      
      db.prepare('UPDATE messages SET token_usage = ? WHERE id = ?').run(cleaned, row.id);
      updatedCount++;
    } catch (error) {
      // Skip invalid JSON, preserve data integrity
      console.warn(`Failed to cleanup token_usage for message ${row.id}:`, error);
    }
  }
  
  return updatedCount;
}
```

- [ ] **Step 2: 运行类型检查**

```bash
npm run typecheck
```

预期：通过

- [ ] **Step 3: 提交修改**

```bash
git add src/lib/db.ts
git commit -m "feat(db): add cleanupCostUsdField function

Add database cleanup function to remove cost_usd from historical
token_usage JSON data. Includes error handling to preserve data integrity."
```

---

### Task 3.2: 集成清理到初始化流程

**Files:**
- Modify: `src/lib/db.ts` (initializeDatabase函数)

**Context:** 将数据清理集成到现有的数据库初始化流程，确保一次性执行。

- [ ] **Step 1: 在initializeDatabase函数末尾调用清理**

在 `src/lib/db.ts` 的 `initializeDatabase` 函数末尾，添加清理调用：

找到 `initializeDatabase` 函数的末尾（约第700-900行区域），在return前添加：

```typescript
// Clean up cost_usd field from historical data (one-time operation)
try {
  const cleanedCount = cleanupCostUsdField();
  if (cleanedCount > 0) {
    console.log(`Cleaned cost_usd from ${cleanedCount} message records`);
  }
} catch (error) {
  console.warn('Failed to cleanup cost_usd field:', error);
}
```

- [ ] **Step 2: 运行类型检查**

```bash
npm run typecheck
```

预期：通过

- [ ] **Step 3: 运行单元测试**

```bash
npm run test:unit
```

预期：通过

- [ ] **Step 4: 提交修改**

```bash
git add src/lib/db.ts
git commit -m "feat(db): integrate cost_usd cleanup into initialization

Execute cost_usd field cleanup during database initialization.
One-time operation with error handling and logging."
```

---

### Task 3.3: 验证数据清理功能

- [ ] **Step 1: 手动测试清理功能**

创建临时测试脚本验证清理逻辑：

```bash
node -e "
const { cleanupCostUsdField, getDb } = require('./src/lib/db.ts');
console.log('Testing cleanup function...');
const count = cleanupCostUsdField();
console.log('Cleaned records:', count);
"
```

预期：输出清理的记录数量

- [ ] **Step 2: 检查数据库数据**

查询数据库验证cost_usd已清理：

```bash
sqlite3 ~/.yi-one/data.db "
SELECT COUNT(*) FROM messages 
WHERE token_usage IS NOT NULL 
  AND json_extract(token_usage, '$.cost_usd') IS NOT NULL;
"
```

预期：结果为0（所有cost_usd已清理）

- [ ] **Step 3: 运行完整测试套件**

```bash
npm run test
```

预期：全部通过

---

### Task 3.4: 最终验证和清理

- [ ] **Step 1: 全局搜索确认无残留**

确认所有cost相关代码已移除：

```bash
grep -r "cost_usd\|total_cost" src/ --include="*.ts" --include="*.tsx"
```

预期：仅测试文件中有cost_usd引用（已移除）

- [ ] **Step 2: 运行完整测试套件**

```bash
npm run test
```

预期：全部通过

- [ ] **Step 3: 运行lint检查**

```bash
npm run lint
```

预期：通过

- [ ] **Step 4: 手动UI验证**

启动开发服务器：
```bash
npm run dev
```

验证：
- 新消息不显示金额
- 现有会话历史消息不显示金额
- token统计功能正常

预期：金额完全移除，其他功能正常

- [ ] **Step 5: 提交最终验证**

```bash
git add -A
git commit -m "chore: final verification after cost tracking removal

All phases complete:
- Phase 1: UI and data extraction removed
- Phase 2: Type definitions removed  
- Phase 3: Database data cleaned

Verified: all tests pass, no cost_usd references in production code."
```

---

## 完成标准

- [ ] 所有阶段任务完成
- [ ] `npm run test` 全部通过
- [ ] `npm run lint` 通过
- [ ] `npm run typecheck` 通过
- [ ] UI中不再显示任何金额信息
- [ ] 数据库中cost_usd数据已清理
- [ ] 代码中无cost相关生产代码引用
- [ ] Git提交历史清晰，每个阶段独立提交

---

## 回滚方案

如果出现问题，可以按阶段回滚：

**阶段1回滚:**
```bash
git revert <phase1-commit-hash>
```

**阶段2回滚:**
```bash
git revert <phase2-commit-hash>
# 需要重新添加cost_usd字段到TokenUsage接口
```

**阶段3回滚:**
无法回滚数据清理，需要重新从SDK消息提取cost_usd数据（如果SDK仍提供）。