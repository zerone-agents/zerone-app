# GitHub Actions 第一阶段 CI 设计

## 目标

为 GitHub 仓库建立第一阶段持续集成，在 Pull Request 合入 `main` 前和合并后验证代码质量、单元测试以及 Electron 生产构建。

## 范围

本阶段只创建 GitHub Actions CI 工作流，不创建 Release、发布、产物上传或浏览器端到端测试流程。

### 触发条件

- `pull_request`：仅目标分支为 `main` 时触发。
- `push`：仅 `main` 分支触发；因此常规功能分支的直接 push 不会运行 CI。
- 不监听 tag；Release/CD 留待后续阶段。

## 工作流设计

工作流位于 `.github/workflows/ci.yml`，使用 `ubuntu-latest`、Node.js 24 和 npm 依赖缓存。工作流权限固定为只读仓库内容。

```text
check ──┐
        ├── unit ──> build（仅 main push）
        └──────────────────────────────────
```

### check

每次受支持的 PR 或 main push 执行。依次运行：

1. `npm ci`
2. `npm run lint`
3. `npm run lint:colors`
4. `npm run typecheck`

### unit

每次受支持的 PR 或 main push 执行，并依赖 `check` 成功。运行：

1. `npm ci`
2. `npm run test:unit`

测试使用项目脚本内置的 Electron Node 模式和测试数据隔离；CI 不设置生产用户目录或业务密钥。

### build

仅合并后 main 的 push 执行，并依赖 `check` 与 `unit` 成功。运行：

1. `npm ci`
2. `npm run electron:build`

该命令已包含 Next.js 生产构建和 Electron 主进程构建，因此不额外执行 `npm run build`。本阶段不执行 `electron:pack`，不生成可发布安装包。

## 暂不启用的能力

- Playwright smoke / E2E：暂不在 CI 执行，因此无需安装 Chromium 或系统浏览器依赖。
- tag 触发的打包、Release、changelog 和上传产物。
- macOS / Windows 平台矩阵。

## 验收标准

- PR 目标为 `main` 时自动运行 check 与 unit。
- 直接 push 到非 main 分支不触发工作流。
- main 合并后，check、unit 成功才运行 `npm run electron:build`。
- CI 失败能在 GitHub PR 与 commit 检查中明确显示对应 job。
