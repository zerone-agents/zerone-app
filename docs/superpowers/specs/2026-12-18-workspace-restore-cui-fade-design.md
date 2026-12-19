# 工作区还原时 CUI 渐现设计

> **Superseded（仅透明度策略）：** 本文最初描述“达到 320px 后才淡入”。当前实现已改为从还原首帧开始 200ms 线性渐显，320px 只控制布局稳定与交互准入。透明度策略以 `2026-12-18-workspace-restore-cui-fade-from-start-design.md` 为准；本文其余 observer 时序、content-box 测量与 Todo Portal 修复仍然有效。

## 背景

改动前，`ChatSessionShell` 在右侧工作区最大化/还原之间直接切换 grid：

- 最大化：`minmax(0, 1fr)`，会话 CUI 区域 `display: none`。
- 还原：立即切为 `minmax(320px, 1fr) auto`，CUI `display: contents`。

右侧工作区自身宽度有 200ms 动画，但 CUI 的 320px 最小列会在还原第一帧突然出现，随后才随工作区收缩逐渐变宽。

本文中的 CUI 指左侧会话内容区，包括会话工具栏、消息列表和输入区。

## 目标

从工作区最大化切回默认布局时：

1. 右侧工作区先自然收缩。
2. CUI 内容从还原首帧开始以 200ms 线性渐显。
3. `320px` 阈值只负责布局稳定和交互准入，不再控制透明度。
4. CUI 渐显时继续随右侧收缩动画一起变宽。
5. `prefers-reduced-motion` 下不做淡入，直接显示。

## 方案

采用两阶段还原和真实宽度阈值：

1. 用户点击还原时，`ChatSessionShell` 先进入 `restoring` 阶段。
2. 此阶段立即使用 `minmax(0, 1fr) auto` 两列 grid：CUI 容器从 0 开始随工作区收缩渐宽，内容从还原首帧开始独立渐显但暂不可交互。
3. `RightWorkspacePanel` 通过 `ResizeObserver` 上报 aside 对 grid 的布局贡献宽度；普通模式为实际 DOM 宽度，fixed overlay 模式为 `0`。
4. `ChatSessionShell` 观察自身 content-box 宽度，计算 `availableWidth = containerWidth - workspaceLayoutWidth`。
5. 当 `availableWidth >= WORKSPACE_LIMITS.conversationMinWidth`（`320px`）时切换到默认两列 grid 并恢复交互；不重置或取消已有的渐显动画。

### 状态模型

- `hidden`：最大化，CUI 不显示也不占位。
- `restoring`：右侧正在收缩，CUI 容器渐宽，内容从首帧开始渐显但暂不可交互。
- `visible`：剩余宽度达到 320px，CUI 恢复交互；透明度动画独立完成。

规则：

- 初始非最大化状态为 `visible`，不播放恢复淡入。
- 最大化时进入 `hidden`。
- 从最大化还原时进入 `restoring`。
- 阈值命中后进入 `visible`。
- 还原过程中再次最大化时直接回到 `hidden`，不等待动画结束。
- 工作区在还原过程中被关闭时，宽度归零会触发阈值，CUI 正常恢复。

### 布局切换

- `hidden`：保持 `grid-template-columns: minmax(0, 1fr)`，CUI 不占位。
- `restoring`：使用 `grid-template-columns: minmax(0, 1fr) auto`，CUI 容器随工作区收缩渐宽，透明度从 0 开始独立渐显；达到 320px 前不可交互。
- `visible`：切换为 `grid-template-columns: minmax(320px, 1fr) auto`，CUI 恢复交互；不重置透明度。
- CUI 淡入使用 200ms 线性 opacity 过渡，从还原首帧开始，与工作区还原时长一致；`motion-reduce:transition-none`。
- 显示 CUI 的包装层必须是有实际盒模型的 grid 区域，不能依赖 `display: contents` 自身执行 opacity 过渡。

### 宽度测量

- `ChatSessionShell` 用 `ResizeObserver` 观察自身容器；阈值判断直接读取 `shellRef.current.clientWidth`，不使用可能陈旧的缓存宽度，避免 panel observer 先于 shell observer 触发时提前揭示。
- `RightWorkspacePanel` 用 `ResizeObserver` 通过 `onGridContributionChange` 上报 aside 对 grid 的布局贡献宽度：普通模式使用 border-box 实际宽度，fixed overlay 模式上报 `0`。
- 工作区布局贡献宽度保存在 ref 中；任一宽度变化时直接读取当前 shell content-box 宽度并计算阈值，只在跨越阈值时更新状态，避免动画期间反复 render。
- 全屏状态通过 `useLayoutEffect` 同步到 committed ref。若“最大化 → 还原”发生在同一批次且全屏从未提交，还原事件立即用当前 refs 重算。
- 已提交全屏后的还原不在事件中使用陈旧宽度决策；`RightWorkspacePanel` 的 observer effect 在 `isFullscreen` 或 overlay 状态变化时清理重建，并在布局提交后重新上报当前布局贡献宽度。
- 共享 `WORKSPACE_LIMITS.conversationMinWidth = 320`，避免 `ChatSessionShell` 和 `RightWorkspacePanel` 各自硬编码。
- `restoring` / `hidden` 阶段会话 pane 使用 `overflow-hidden` 裁剪透明内容；`visible` 阶段改为 `overflow-visible`，保留 CUI 弹层向工作区方向溢出的能力。
- `SessionTodoCapsule` 的 360px 详情弹层使用仓库现有 Portal Popover，避免被 `ChatView` 与会话 pane 的祖先 `overflow-hidden` 裁剪；保留 200ms hover 打开/关闭延迟。

## 影响范围

- `src/components/chat/ChatSessionShell.tsx`
- `src/components/workspace/RightWorkspacePanel.tsx`
- 会话区淡入包装层所需的最小结构调整
- 共享宽度常量
- 相关单元测试

不改变工作区 Tab、终端、文件预览、resize 持久化和认证逻辑。

## 验证

单元测试只验证状态机、阈值判断和 DOM/CSS 接线：

1. 初始默认布局直接显示 CUI。
2. 最大化后 CUI 不占位。
3. 还原早期 `availableWidth < 320` 时 CUI 容器渐宽，内容已从首帧开始渐显但不可交互。
4. `availableWidth >= 320` 时切换两列 grid，CUI 恢复交互，透明度动画独立完成。
5. 还原中再次最大化会立即隐藏。
6. `RightWorkspacePanel` 正确上报布局贡献宽度，并在 fixed overlay 模式下上报 `0`。
7. 既有工作区 UI、无障碍和会话输入回归测试保持通过。

真实 Electron 验收需检查：

1. 最大化切回默认时没有 CUI 突然占位。
2. CUI 从还原首帧开始渐显，剩余约 320px 时恢复交互。
3. 淡入后 CUI 随右侧动画继续变宽。
4. 消息列表、输入框和会话工具栏在出现后可正常交互。
5. `prefers-reduced-motion` 时没有明显淡入动画。

## 非目标

- 不调整 `320px` 最小宽度数值。
- 不改变右侧工作区宽度持久化逻辑。
- 不修改工作区内部 Tab 行为。
- 不引入全局动画框架。
