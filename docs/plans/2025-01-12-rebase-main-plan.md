# Rebase Main 执行计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将 `refactor/remove-env-based-provider-config` 分支 rebase 到 `main` 最新，保持所有 61 个 commits 独立。

**方法:** 标准 rebase + 每 ~5 个 commits 手动验证。

**分支状态:**
- 当前分支: `refactor/remove-env-based-provider-config`
- 待 rebase commits: 61 个
- main 领先 commits: ~80 个
- 分叉点: `c124849`

---

## Phase 1: 准备工作

### Task 1.1: 创建安全回退点

**Step 1: 确认当前状态**

```bash
git status
```

预期输出: `nothing to commit, working tree clean`

**Step 2: 创建备份分支**

```bash
git branch backup-refactor-$(date +%Y%m%d-%H%M)
```

预期输出: 无输出（成功时静默）

**Step 3: 确认备份创建成功**

```bash
git branch | grep backup
```

预期输出: 显示 `backup-refactor-<timestamp>`

---

### Task 1.2: 更新 main 分支

**Step 1: 拉取最新 main**

```bash
git fetch origin main:main
```

预期输出: 显示更新日志（如有新 commits）

**Step 2: 确认 main 最新**

```bash
git log main --oneline -5
```

预期输出: 显示 main 最新 5 个 commits

---

## Phase 2: 执行 Rebase

### Task 2.1: 启动 Rebase

**Step 1: 开始 rebase**

```bash
git rebase main
```

预期行为:
- 无冲突: 直接完成所有 61 个 commits 的 rebase
- 有冲突: Git 暂停，显示冲突文件

---

### Task 2.2: 冲突处理（如有）

当出现冲突时执行以下步骤：

**Step 1: 查看冲突状态**

```bash
git status
```

查看 `both modified:` 标记的文件列表

**Step 2: 解决冲突**

对于每个冲突文件：
1. 打开文件，找到 `<<<<<<<` 标记
2. 手动合并代码（保留需要的部分）
3. 删除冲突标记
4. 保存文件

**Step 3: 标记冲突已解决**

```bash
git add <冲突文件路径>
```

**Step 4: 继续 rebase**

```bash
git rebase --continue
```

**回退选项**（如需放弃）：

```bash
git rebase --abort
```

---

## Phase 3: 验证检查点

**关键检查点**（按应用顺序）：

| CP | Commit | 描述 | 验证命令 |
|----|--------|------|----------|
| CP1 | `74ba07f` | ProviderService 添加 | `npm run test` |
| CP2 | `ec0a7a1` | ProviderService 架构完成 | `npm run test` |
| CP3 | `df9c018` | Resolver 重构完成 | `npm run test` |
| CP4 | `4fb885c` | Provider UI 简化完成 | `npm run test` |
| CP5 | `dabbbfa` | Provider 环境变量移除 | `npm run test` |
| CP6 | `cf421df` | Debug logging 添加 | `npm run test` |
| CP7 | `13a17d3` | 最终完成 | `npm run test && npm run lint` |

### Task 3.1: 检查点验证

在每个关键 commit 后执行：

**Step 1: 确认当前 commit**

```bash
git log --oneline -1
```

**Step 2: 运行测试**

```bash
npm run test
```

预期输出: 所有测试通过

**Step 3: 如测试失败，回退到上一个检查点**

```bash
git rebase --abort  # 如果还在 rebase 中
# 或
git reset --hard <上一个检查点 commit>
```

---

## Phase 4: 完成验证

### Task 4.1: 最终验证

**Step 1: 确认所有 commits 已应用**

```bash
git log --oneline main..HEAD | wc -l
```

预期输出: `61`（或相近数字，如果部分 commits 已在 main 中）

**Step 2: 运行完整测试**

```bash
npm run test
```

预期输出: 所有测试通过

**Step 3: 运行 lint**

```bash
npm run lint
```

预期输出: 无错误

**Step 4: 可选 - 运行构建**

```bash
npm run build
```

预期输出: 构建成功

---

## Phase 5: 推送更新

### Task 5.1: 推送到远程

**Step 1: 确认当前分支**

```bash
git branch --show-current
```

预期输出: `refactor/remove-env-based-provider-config`

**Step 2: Force push（使用 --force-with-lease 安全推送）**

```bash
git push --force-with-lease origin refactor/remove-env-based-provider-config
```

**Step 3: 清理备份分支（可选）**

```bash
git branch -d backup-refactor-<timestamp>
```

---

## 高概率冲突区域指南

### src/lib/db.ts

**冲突原因**: schema 变更

**解决策略**:
1. 保留新的 schema 版本号（更高版本）
2. 合并 migration 函数（按顺序保留所有 migration）
3. 确保所有字段定义一致

### src/types/index.ts

**冲突原因**: 类型定义变更

**解决策略**:
1. 保留更完整的类型定义
2. 确保 Provider 相关类型使用新的 protocol 定义
3. 检查是否有废弃字段残留

### src/lib/provider-*.ts

**冲突原因**: Provider 大重构

**解决策略**:
1. 优先保留重构后的简化版本
2. 检查 main 是否有新增功能需要保留
3. 确保 AuthStyle、ProviderPreset 等类型一致

---

## 回滚方案

| 场景 | 命令 |
|------|------|
| Rebase 中途放弃 | `git rebase --abort` |
| Rebase 完成后回退 | `git reset --hard backup-refactor-<timestamp>` |
| 推送后发现严重问题 | `git push --force origin <backup-branch>:refactor/remove-env-based-provider-config` |

---

## 预计时间

- 准备: 5 分钟
- Rebase 执行: 30-90 分钟（取决于冲突数量）
- 验证: 10-20 分钟
- **总计**: 45-120 分钟