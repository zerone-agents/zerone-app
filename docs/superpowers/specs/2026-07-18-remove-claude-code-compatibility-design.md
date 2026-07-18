# 去除 Claude Code 兼容层设计

## 目标

移除 Zerone 对 Claude Code CLI 的产品、配置和运行时兼容层，使应用仅通过 `@zerone-agent/open-agent-sdk` 和 Provider 配置运行 Agent。

## 保留边界

- 保留 Anthropic 作为普通 Provider，以及模型 ID 中真实存在的 `claude-*` 名称。
- 保留研究资料中为了比较模型而出现的 Claude 名称。
- 不保留 Claude Code CLI 导入、安装检测、设置、环境变量、产品文案或旧测试断言。

## 删除与重命名

- 删除已隐藏的 `CliSettingsSection`、其 SettingsLayout 分支、专用翻译键和相关测试预期。
- 删除 `platform.ts` 中 Claude CLI 二进制检测与安装分类；删除 `CLAUDE_CODE_GIT_BASH_PATH` 的专用处理。
- 将 `resolveForClaudeCode` 改为 `resolveForAgentRuntime`，同步调用方、类型注释和测试。
- 删除 Provider resolver 中 Claude Code 专用说明；保留 SDK 所需的 `settingSources: ['user', 'project']` 配置。
- 清理 MCP、Bridge、权限、工具目录、应用 metadata、Electron 打包配置、README、架构文档和旧测试计划/报告中不反映当前产品的 Claude 说法。

## 验证

- `rg -n -i 'claude code|claude cli|claude gui|claude chat|CLAUDE_CODE'` 不应在产品源码、测试或用户文档中产生匹配；模型 ID 与研究资料除外。
- `npm test` 通过。
- `git diff --check` 通过。
