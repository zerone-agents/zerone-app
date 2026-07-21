# GitHub Actions 第一阶段 CI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 PR → main 与合并后的 main 提供 GitHub Actions 质量检查、单元测试和 Electron 构建验证。

**Architecture:** 创建一个单独的 `.github/workflows/ci.yml` 工作流，使用 `check`、`unit`、`build` 三个 job。`check` 和 `unit` 覆盖每个受支持事件；`build` 仅在 main 的 push 且前置 job 成功后运行，以避免在 PR 上重复构建。

**Tech Stack:** GitHub Actions、`actions/checkout@v4`、`actions/setup-node@v4`、Node.js 24、npm、现有 package scripts。

## Global Constraints

- 只触发 `pull_request`（目标 `main`）与 `push`（分支 `main`）。
- 常规功能分支的直接 push 不运行此工作流。
- `permissions` 必须固定为 `contents: read`。
- 所有 job 使用 `ubuntu-latest` 和 Node.js 24，并通过 `actions/setup-node` 缓存 npm。
- 暂不运行 Playwright smoke/E2E、tag/release、产物上传或跨平台打包。
- Electron job 只能执行 `npm run electron:build`，不重复调用 `npm run build`。

---

### Task 1: 创建第一阶段 CI 工作流

**Files:**
- Create: `.github/workflows/ci.yml`
- Test: GitHub Actions workflow YAML 校验与本地项目命令

**Interfaces:**
- Consumes: `package.json` scripts `lint`, `lint:colors`, `typecheck`, `test:unit`, `electron:build`。
- Produces: GitHub workflow 名称 `CI`，以及 `check`、`unit`、`build` job check-runs。

- [ ] **Step 1: 写入工作流触发、权限和共享安装步骤**

创建 `.github/workflows/ci.yml`，以以下结构限制触发范围和依赖安装：

```yaml
name: CI

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci
```

- [ ] **Step 2: 实现 check job**

在 `check` 的安装步骤后依次加入以下命令，任何一项失败都使 job 失败：

```yaml
      - run: npm run lint
      - run: npm run lint:colors
      - run: npm run typecheck
```

- [ ] **Step 3: 实现 unit job 及其依赖**

添加 `unit` job，声明 `needs: check`，重复 checkout、Node 24、npm cache 和 `npm ci` 安装步骤，然后执行：

```yaml
      - run: npm run test:unit
```

该 job 不设置 `HOME` 或 `ZERONE_DATA_DIR`，因为 `src/__tests__/unit/setup.ts` 与各测试已创建并清理隔离数据目录。

- [ ] **Step 4: 实现 main 专属 build job**

添加 `build` job，声明 `needs: [check, unit]`，并用以下条件限制为 main 分支 push：

```yaml
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
```

重复 checkout、Node 24、npm cache 和 `npm ci` 后，且只执行：

```yaml
      - run: npm run electron:build
```

- [ ] **Step 5: 校验工作流结构和本地命令**

运行：

```bash
npm run lint:colors
npm run typecheck
npm run test:unit
npm run electron:build
```

预期：前两项和 Electron 构建成功；单元测试必须通过，或明确记录现有、与本工作流无关的失败断言及其输出。检查 `.github/workflows/ci.yml` 确认其只包含允许的事件、三项 job、只读权限，以及没有 Playwright/release/upload 步骤。

- [ ] **Step 6: 提交工作流**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: add first-phase GitHub Actions workflow"
```

## Self-Review

- Spec coverage：Task 1 覆盖受限触发、check、unit、仅 main build、Node/npm cache、只读权限和明确排除的 browser/CD 范围。
- Completeness：每个工作流字段与验证命令均已明确列出。
- Type consistency：所有命令与 `package.json` 的既有 scripts 完全一致；job 名称在依赖与条件中一致。
