# 工作区还原时 CUI 从首帧开始渐显设计

## 背景

当前实现把透明度与 320px 阈值绑定：

- `restoring` 阶段 CUI 容器随工作区收缩渐宽，但内容保持 `opacity: 0`。
- 剩余宽度达到 320px 后才进入 `visible`，再用 200ms 线性过渡淡入。

这导致用户看到的是“先空等宽度，到 320px 才开始渐显”。新要求是：点击还原后 CUI 内容立即开始渐显，320px 阈值只继续负责布局稳定和交互准入。

本设计补充 `2026-12-18-workspace-restore-cui-fade-design.md`，不替换其中关于 observer 时序、content-box 测量和 Portal 弹层的修复。

## 目标

1. 从已提交的全屏状态点击还原后，CUI 内容从还原第一帧开始以 200ms 线性渐显。
2. CUI 容器仍随工作区收缩从 0 自然渐宽，不突然占据 320px。
3. 320px 阈值继续控制 `inert` / `aria-hidden` 和最终 `minmax(320px, 1fr)` 布局，但不再控制透明度。
4. 初始非全屏状态直接可见，不播放渐显。
5. `prefers-reduced-motion` 下不使用透明度动画。
6. 快速再次最大化、卸载组件或全屏从未提交时，不留下错误的动画状态。

## 方案

采用独立淡入状态，保持布局阶段与视觉阶段解耦：

- 保留 `ConversationPhase = 'hidden' | 'restoring' | 'visible'`，继续表示布局和交互状态。
- 新增独立的对话透明度状态，初始值为 `1`。
- 进入 `hidden` 时取消待执行的动画帧，并将透明度设为 `0`。
- 从已提交全屏状态进入 `restoring` 时，先将透明度设为 `0`，再通过 `requestAnimationFrame` 设为 `1`，触发 200ms 线性过渡。
- 进入 `visible` 时只更新布局和交互准入，不重置透明度；因此 320px 阈值不会重新开始或截断渐显。
- 若“最大化 → 还原”发生在同一批次且全屏从未提交，则没有可见的全屏帧，直接保持透明度 `1`，不播放还原渐显。
- 组件卸载时取消待执行的动画帧。

### 状态与样式

- `hidden`：`display: none`，透明度为 `0`，不可交互。
- `restoring`：`minmax(0, 1fr) auto`，容器渐宽；透明度从 `0` 过渡到 `1`；达到 320px 前仍 `inert` / `aria-hidden`。
- `visible`：`minmax(320px, 1fr) auto`，恢复交互；透明度保持 `1`。
- pane 持续保留 `transition-opacity duration-200 ease-linear motion-reduce:transition-none`。
- `restoring` / `hidden` 继续使用 `overflow-hidden`；`visible` 使用 `overflow-visible`，保留 Portal 弹层修复成果。

## 边界情况

- **快速再次最大化**：取消尚未执行的动画帧，立即隐藏并清零透明度。
- **全屏从未提交**：同一批次内最大化后马上还原，不产生可见全屏帧，因此不播放渐显。
- **提前达到 320px**：交互和最终 grid 可以立即稳定，但透明度仍按本次还原的 200ms 过渡完成。
- **工作区在还原中关闭**：宽度归零可立即达到 320px 阈值，透明度继续独立完成。
- **reduced motion**：CSS 禁用过渡，透明度在下一帧直接为 `1`。

## 影响范围

- `src/components/chat/ChatSessionShell.tsx`
- `src/__tests__/unit/chat-session-shell.test.ts`
- 必要的浏览器动画回归测试
- 本设计文档

不改变 320px 数值、工作区宽度持久化、Tab、终端、文件预览、observer 时序修复或 Todo Portal 弹层。

## 验证

单元测试验证：

1. 初始 `visible` 状态透明度为 `1`，不播放动画。
2. 已提交全屏后还原，`restoring` 首帧透明度为 `0`，动画帧执行后为 `1`。
3. 达到 320px 时只切换布局与交互状态，不重置透明度。
4. 320px 前内容已开始渐显，但仍保持 `inert` / `aria-hidden`。
5. 快速再次最大化会取消待执行动画帧并隐藏。
6. 全屏从未提交的快速还原不播放渐显。
7. reduced-motion 与 200ms 线性过渡的 CSS 接线保持不变。

真实 Electron 验收需检查：

1. 点击还原后 CUI 内容立即开始渐显，不再空等至 320px。
2. CUI 容器仍随工作区收缩自然变宽。
3. 320px 前可见但不可交互，达到阈值后可正常操作。
4. 快速再次最大化不会出现残留淡入。
