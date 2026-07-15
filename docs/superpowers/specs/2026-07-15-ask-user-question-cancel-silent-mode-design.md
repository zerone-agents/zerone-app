# AskUserQuestion 取消静默模式

## 背景

当用户在设置中开启「Auto-approve All Actions」(skipPermissions) 时，AskUserQuestion 工具会进入「静默模式」— AI 自动选择答案而不向用户提问。这导致 AI 在需要用户做选择时无法获得真实输入，而是自作主张。

## 目标

将 AskUserQuestion 的行为与 auto-approve 设置解耦：
- Auto-approve 仅控制**工具权限**（跳过 canUseTool 确认）
- AskUserQuestion **始终**正常弹窗向用户提问

## 改动范围

仅 `src/lib/agent-client.ts`：

1. 从 `AskUserStreamContext` 接口删除 `skipPermissions` 字段
2. 删除 `if (ctx.skipPermissions)` 静默模式判断（返回 "silent mode" 的分支）
3. 从 `askUserContextALS.enterWith()` 调用中移除 `skipPermissions` 参数

## 不需要改动

- i18n 文案（auto-approve 描述仍然准确）
- 设置 UI（auto-approve 开关保持不变）
- `question-registry.ts`（不受影响）
- `resolve-config.ts`（skipPermissions 仍控制 permissionMode）

## 效果矩阵

| 场景 | 改动前 | 改动后 |
|------|--------|--------|
| auto-approve 关闭 | AskUserQuestion 正常弹窗 | 不变 |
| auto-approve 开启 | AskUserQuestion 静默，AI 自动选 | 正常弹窗问用户 |
| 工具权限确认 | skipPermissions 控制 | 不变 |
