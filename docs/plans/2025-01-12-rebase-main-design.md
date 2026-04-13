# Rebase Main 设计方案

## 背景

将 `refactor/remove-env-based-provider-config` 分支 rebase 到 `main` 最新。

**分支状态**：
- 当前分支：`refactor/remove-env-based-provider-config`
- 待 rebase commits：~50 个
- main 领先 commits：~80 个（含多个 merge commits）
- 工作区状态：干净

## 目标

- 保持所有 commits 独立（不 squash）
- 手动解决冲突
- 每 ~5 个 commits 验证一次
- 直接在当前分支操作

## 方法选择

**采用方法 A：标准 Rebase + 手动检查点**

优点：
- 简单直接
- 完全控制验证时机
- 冲突处理灵活

## 执行流程

### 1. 准备工作

```bash
# 确保工作区干净
git status

# 创建安全回退点
git branch backup-refactor-$(date +%Y%m%d-%H%M)

# 拉取最新 main
git fetch origin main:main
```

### 2. 开始 Rebase

```bash
git rebase main
```

### 3. 冲突处理

1. Git 暂停并显示冲突文件
2. 手动解决冲突：`git status` → 编辑冲突文件 → `git add <files>`
3. 继续：`git rebase --continue`
4. 放弃：`git rebase --abort`

### 4. 验证检查点

每约 5 个 commits 后运行：

```bash
git log --oneline -5
npm run test
```

**关键检查点**（基于 commits）：

| 检查点 | Commit | 描述 |
|--------|--------|------|
| CP1 | ec0a7a1 | ProviderService 架构完成 |
| CP2 | df9c018 | Provider resolver 重构完成 |
| CP3 | 4fb885c | Provider UI 重构完成 |
| CP4 | cf421df | Debug logging 添加 |
| CP5 | 13a17d3 | 最终完成 |

## 高概率冲突区域

| 区域 | 原因 | 冲突级别 |
|------|------|----------|
| src/lib/db.ts | schema 变更 | 高 |
| src/types/index.ts | 类型定义变更 | 高 |
| src/lib/provider-* | Provider 大重构 | 高 |
| src/components/provider* | Provider UI 重构 | 中 |
| src/i18n/*.ts | i18n 更新 | 低 |

## 回滚方案

| 场景 | 命令 |
|------|------|
| 放弃当前 rebase | git rebase --abort |
| 回到备份分支 | git reset --hard backup-refactor-<date> |

## 完成后验证

```bash
npm run test
npm run lint
npm run build  # 可选
```

## 推送

```bash
git push --force-with-lease origin refactor/remove-env-based-provider-config
```