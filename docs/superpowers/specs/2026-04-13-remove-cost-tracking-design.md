# 移除消耗金额统计功能设计

**日期**: 2026-04-13  
**状态**: 设计阶段  
**类型**: 功能移除

## 背景

当前系统中包含消耗金额(cost_usd)统计功能，在每条AI消息的token使用情况中显示金额（如 `$0.0012`）。经过评估，该功能不再需要，需要完全移除。

## 目标

- 完全移除消耗金额统计功能，包括UI显示、数据提取逻辑、类型定义和历史数据
- 采用分阶段实施，确保每个阶段的变更可控、可测试
- 保持系统稳定性和向后兼容性

## 非目标

- 不修改Usage统计页面的token统计功能
- 不修改数据库schema（token_usage字段保持TEXT类型）
- 不修改SDK消息处理逻辑（仅不提取cost字段）

## 实施方案

采用三阶段渐进式实施，每阶段完成后进行完整测试验证。

### 阶段1: 移除UI显示和数据提取

**目标**: 移除前端显示和数据提取逻辑，用户界面不再显示金额信息

**修改文件**:

1. **`src/components/chat/MessageItem.tsx`**
   - 移除 `TokenUsageDisplay` 组件中的 `costStr` 变量（第186-188行）
   - 移除金额显示逻辑（第192、196行的 `costStr` 引用）
   - 简化为仅显示token数量统计

2. **`src/lib/agent-client.ts`**
   - 修改 `extractTokenUsage` 函数（第110-119行）
   - 移除第117行的 `cost_usd` 字段提取和赋值
   - 返回的 `TokenUsage` 对象不再包含 `cost_usd` 字段

3. **测试文件更新**:
   - `src/__tests__/unit/message-input-interactions.test.ts`: 更新测试描述
   - `src/__tests__/unit/timezone-boundaries.test.ts`: 移除测试数据中的 `cost_usd` 字段（第346、356、393、436、447行）

**验证**: 
```bash
npm run test  # 运行 typecheck + unit tests
```

### 阶段2: 移除类型定义

**目标**: 从类型系统中移除cost_usd字段定义

**修改文件**:

1. **`src/types/index.ts`**
   - 从 `TokenUsage` 接口中移除第303行的 `cost_usd?: number` 字段定义
   - 保留其他字段: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`

**验证**:
```bash
npm run typecheck && npm run test
```

### 阶段3: 清理数据库数据

**目标**: 清理历史数据中的cost_usd字段，减少存储空间

**实施方案**:

在 `src/lib/db.ts` 中添加数据清理逻辑：

1. **检测逻辑**:
   - 读取所有 `messages` 表中 `token_usage IS NOT NULL` 的记录
   - 解析JSON数据
   - 检查是否包含 `cost_usd` 字段

2. **清理逻辑**:
   - 对于包含 `cost_usd` 字段的记录，移除该字段
   - 重新序列化JSON并更新记录

3. **执行时机**:
   - 集成到现有的schema migration流程
   - 使用标记字段避免重复执行（如检查schema version或专门的清理标记）

4. **错误处理**:
   - 解析失败时跳过该记录（保持数据完整性）
   - 记录清理日志便于问题排查

**验证**:
```bash
npm run test
# 手动验证: 检查现有会话中的消息不再包含cost_usd数据
```

## 影响范围分析

### 需要修改的文件
- `src/components/chat/MessageItem.tsx` (UI显示)
- `src/lib/agent-client.ts` (数据提取)
- `src/types/index.ts` (类型定义)
- `src/lib/db.ts` (数据清理)
- `src/__tests__/unit/message-input-interactions.test.ts` (测试)
- `src/__tests__/unit/timezone-boundaries.test.ts` (测试)

### 无需修改的区域
- **Usage统计页面** (`src/components/settings/UsageStatsSection.tsx`): 本身就不统计金额，无需修改
- **数据库schema**: `token_usage` 是TEXT字段，存储JSON，schema保持不变
- **API路由** (`src/app/api/usage/stats/route.ts`): 统计接口不涉及金额，无需修改

### 向后兼容性
- 即使数据库中存在 `cost_usd` 字段，系统也能正常运行（阶段1-2）
- 代码移除后，旧的cost_usd数据仅占用存储空间，不影响功能（阶段3前）
- 阶段3清理后，数据完全移除，不影响现有功能

## 成功标准

1. **功能验证**
   - ✅ UI界面不再显示任何金额信息
   - ✅ 所有现有功能正常运行（token统计、消息显示等）

2. **代码质量**
   - ✅ TypeScript类型检查通过
   - ✅ 所有单元测试通过
   - ✅ ESLint检查通过
   - ✅ 代码中不再有 `cost_usd` 或 `total_cost_usd` 的生产代码引用

3. **数据验证**
   - ✅ 数据库中的历史 `cost_usd` 数据已清理（阶段3后）
   - ✅ 现有会话和消息正常显示，无数据丢失

## 风险与缓解

| 风险 | 影响 | 缓解措施 |
|------|------|----------|
| 遗漏cost_usd引用 | 功能异常 | 使用全局搜索确保所有引用已移除 |
| 数据迁移失败 | 数据损坏 | 实施错误处理，失败时跳过记录保持完整性 |
| 测试覆盖不足 | 回归问题 | 每阶段运行完整测试套件，包括冒烟测试 |

## 时间线

- **阶段1**: 1-2小时（UI和数据处理修改 + 测试验证）
- **阶段2**: 30分钟（类型定义修改 + 测试验证）
- **阶段3**: 1小时（数据清理实现 + 测试验证）

**总计**: 约3小时

## 后续工作

无。功能移除后不需要后续维护。