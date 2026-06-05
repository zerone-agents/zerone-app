# Memory Auto-Updater & Dreaming Refactor Design

## Context

记忆系统有三条更新路径，其中 Auto Updater 和 Dreaming 都使用"LLM 返回 JSON → 代码解析 → 调 provider"的模式，与 SDK 内置的 Memory Tool 功能重叠。

| 路径 | 触发 | 执行方式 |
|------|------|----------|
| Memory Tool | Agent 对话中自主调用 | SDK tool call → provider |
| Auto Updater | 每 5 条消息 / 延迟 10 分钟 | 裸 agent → JSON → 代码解析 → provider |
| Dreaming | 每天凌晨 3 点 | 裸 agent → JSON → 代码解析 → provider |

问题：
1. Auto Updater 和 Dreaming 各自维护了一套 JSON 解析 + 校验 + 执行逻辑，与 Memory Tool 能力重叠
2. 全部内容塞在单条 prompt 里，角色/规则/数据混杂，无 system/user 分离
3. Dreaming 强制输出结构化 analysis JSON，代码消费点有限（仅工作区晋升和审计日志）
4. 裸 agent 带全套工具 + maxTurns:1，实际只需 Memory Tool

## Goal

- Auto Updater 改为 ToolCall 模式，复用 Memory Tool，删除自定义 JSON 解析
- Dreaming 改为自然语言推理 + ToolCall 模式
- 两者均拆分 system prompt / user prompt
- 保持现有行为不变：触发时机、debounce、工作区晋升、审计日志

## Current Design

### Auto Updater

**调用方式：**
```
createAgent({ maxTurns: 1, permissionMode: 'bypassPermissions' })
agent.prompt(singlePrompt)  →  返回 JSON 文本
```

**Prompt 结构**（`auto-updater.ts buildPrompt`）：
```
角色 + 规则 + JSON 示例格式  ← 静态
当前记忆：${snapshot}         ← 动态
最近对话：${transcript}       ← 动态
```

**输出处理：**
1. `parseResponse(raw)` — 剥离 markdown 代码块，JSON.parse
2. `isValidOperation()` — 校验 action/target/字段类型
3. `executeOperation()` — 直接调 `memoryProvider.add/replace/remove`

### Dreaming

**调用方式：**
```
createAgent({ maxTurns: 1, permissionMode: 'bypassPermissions' })
agent.prompt(singlePrompt)  →  返回 JSON 文本
```

**Prompt 结构**（`dream-prompt.ts buildDreamingPrompt`）：
```
角色 + 身份(systemPrompt) + 评分维度 + JSON 格式  ← 静态
用量统计 + 记忆快照 + 用户画像 + 工作区记忆 + 对话记录  ← 动态
```

**输出处理：**
1. `safeParseResponse(raw)` — 剥离 markdown 代码块，JSON.parse
2. `isValidAnalysisItem()` — 校验评分字段完整性
3. `isValidOperation()` — 校验操作字段
4. 遍历 `analysis`，composite ≥ 7 且 suggestion ≠ remove → 工作区晋升
5. 遍历 `operations` → `memoryProvider.add/replace/remove`

## Proposed Design

### Auto Updater — ToolCall 模式

**调用方式：**
```
createAgent({
  maxTurns: 10,
  permissionMode: 'bypassPermissions',
  allowedTools: ['Memory'],
  systemPrompt: SYSTEM_PROMPT,
})
agent.prompt(userPrompt)
```

**Prompt 拆分：**

System prompt（静态）：
```
你是记忆管家。回顾最近的对话和当前记忆，判断是否需要更新。

规则：
- 添加前检查是否已有同类条目，冲突用 replace 而非 add
- replace 的 old_text 必须精确匹配
- 只记录对后续对话有持续价值的信息
- 无需更新时不调用任何工具
```

User prompt（动态）：
```
当前记忆：
${snapshot}

最近对话：
${transcript}
```

**输出处理：**
- 删除 `parseResponse` / `isValidOperation` / `executeOperation`
- 从 `result` 中提取 tool call 记录作为审计数据

### Dreaming — 自然语言推理 + ToolCall

**调用方式：**
```
createAgent({
  maxTurns: 20,
  permissionMode: 'bypassPermissions',
  allowedTools: ['Memory'],
  systemPrompt: SYSTEM_PROMPT,
})
agent.prompt(userPrompt)
```

**Prompt 拆分：**

System prompt（静态）— 显式定义两阶段 workflow，防止 LLM 跳步：
```
你是 {agentName} 的记忆整理专家。

{agentSystemPrompt}

你必须严格按照以下两个阶段执行，不可跳过或合并阶段：

## 阶段一：分析

逐条审阅用户提供的所有记忆条目（工作记忆、用户画像、工作区记忆），
对每一条用自然语言说明你的判断：
- 是否仍然准确、相关、精炼
- 是否与其他条目重复或矛盾
- 建议保留、更新、合并还是移除

对于工作区记忆，额外判断质量是否足够高，值得晋升为全局长期记忆。

完成所有条目审阅后，输出一份完整的分析报告。
此阶段**不可调用任何工具**。

## 阶段二：执行

基于阶段一的分析报告结论，调用 Memory 工具执行变更：
- 需要更新的条目 → replace
- 需要新增的条目 → add（工作区晋升也用 add）
- 需要移除的条目 → remove
- 需要合并的条目 → remove 旧的 + add 合并后的

如果阶段一的结论是无需变更，则不调用任何工具，直接结束。
```

User prompt（动态）：
```
## 当前状态
- 工作记忆：${memStats}
- 用户画像：${userStats}
- 工作区记忆：${workspaceStats}

## 工作记忆内容
${memorySnapshot}

## 用户画像内容
${userSnapshot}

## 工作区记忆
${workspaceSnapshot}
（质量足够高的条目可晋升为全局记忆）

## 近期对话
${recentMessages}
```

**输出处理：**
- 删除 `safeParseResponse` / `isValidAnalysisItem` / `isValidOperation`
- 删除 `calculateCompositeScore` / `dream-scoring.ts`
- 工作区晋升：LLM 自主判断，直接调 Memory.add
- 审计日志：记录 LLM 的推理文本（`result.text`）+ 实际 tool call 结果

## Comparison

### Auto Updater

| | Before | After |
|---|---|---|
| 调用方式 | `agent.prompt()` → JSON 文本 | `agent.prompt()` → tool calls |
| maxTurns | 1 | ~10 |
| 可用工具 | 全套（实际不用） | Memory only |
| JSON 解析 | 自定义 parseResponse + isValidOperation | 无 |
| 执行方式 | 代码调 provider | SDK 自动执行 Memory Tool |
| Prompt 结构 | 单条混合 | system / user 分离 |
| System prompt 缓存 | 不支持 | Anthropic 等支持 |
| 删除代码 | — | parseResponse, isValidOperation, executeOperation (~70 行) |

### Dreaming

| | Before | After |
|---|---|---|
| 调用方式 | `agent.prompt()` → JSON 文本 | `agent.prompt()` → 分析报告 + tool calls |
| maxTurns | 1 | ~20 |
| 可用工具 | 全套（实际不用） | Memory only |
| JSON 解析 | 自定义 safeParseResponse + 双重校验 | 无 |
| 记忆评分 | 强制 4 维度 1-10 分 + composite 计算 | 阶段一自然语言分析报告（LLM 不可跳步） |
| 工作区晋升 | 代码判断 composite ≥ 7 | LLM 自主判断并调 Memory.add |
| 审计日志 | 结构化 JSON（analysis + operations） | 阶段一分析报告文本 + 阶段二 tool call 记录 |
| Prompt 结构 | 单条混合 | system / user 分离 |
| 删除代码 | — | dream-scoring.ts, safeParseResponse, 双重校验 (~120 行) |

## Pros & Cons

### Before（当前方案）

优点：
- maxTurns: 1，单次 API 调用，token 消耗可控
- 输出格式完全可控，代码可以精确处理每个字段
- Dreaming 的结构化评分支持跨天量化对比

缺点：
- 自定义 JSON 解析脆弱（markdown 代码块、畸形 JSON、字段名不一致 old_text vs oldText）
- 与 Memory Tool 功能重叠，维护两套 add/replace/remove 执行逻辑
- Prompt 混合静态规则和动态数据，模型可能对规则部分的注意力不足
- 裸 agent 带全套工具但 maxTurns: 1，模型理论上可调任意工具
- Dreaming 的评分维度（relevance/accuracy/uniqueness/conciseness）的量化价值有限，目前无消费者做跨天对比分析

### After（提议方案）

优点：
- 复用 SDK Memory Tool，删除自定义解析和执行代码（共 ~190 行）
- system/user prompt 分离，结构更清晰
- 部分 provider 对 system prompt 有缓存，省 token
- LLM 自然语言推理比强制 1-10 评分表达力更强
- 工作区晋升由 LLM 自主判断，与人工设计的评分规则相比可能更贴合语义
- 只暴露 Memory Tool，不会误调其他工具
- 审计日志更可读（自然语言推理 > 数组分数）

缺点：
- maxTurns 增大，token 消耗和延迟上升（尤其 Dreaming）
- 输出不再完全确定性，同一输入可能产生不同操作
- 丢失结构化评分，无法做跨天量化对比（但目前无此需求）
- tool call 失败时的错误处理依赖 SDK 行为，不如当前逐条 try-catch 精细
- Dreaming maxTurns: 20 意味着 agent 可能在一次 dreaming 中执行大量操作，需要关注成本

## Affected Files

| 文件 | 变更 |
|------|------|
| `src/lib/memory/auto-updater.ts` | 重构为 ToolCall 模式，删除 parseResponse/isValidOperation/executeOperation |
| `src/lib/dreaming/dream-prompt.ts` | 拆分 system/user prompt，删除评分维度和 JSON 格式要求 |
| `src/lib/dreaming/dream-engine.ts` | 重构为 ToolCall 模式，删除 safeParseResponse/双重校验 |
| `src/lib/dreaming/dream-scoring.ts` | 删除 |
| `src/lib/dreaming/dream-types.ts` | 精简，移除评分相关类型 |
| `src/lib/agent-client.ts` | callModel 配置调整（allowedTools, systemPrompt, maxTurns） |
| `src/__tests__/unit/memory-auto-updater.test.ts` | 适配新接口 |

## Open Questions

1. Dreaming 的 maxTurns 上限多少合适？需要实测单次 dreaming 的实际 tool call 数量
2. 审计日志格式：阶段一分析报告（result.text）+ 阶段二 tool call 记录，具体结构待定
3. Auto Updater 的 callModel 创建 agent 时是否需要注入 memorySnapshot（当前是通过 prompt 传入），改为 ToolCall 后 agent 是否能通过 Memory Tool 自己读取
