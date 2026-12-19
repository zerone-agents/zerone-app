# 工作区还原时 CUI 从首帧开始渐显设计

## 背景

当前实现把透明度与 320px 阈值绑定：

- `restoring` 阶段 CUI 容器随工作区收缩渐宽，但内容保持 `opacity: 0`。
- 剩余宽度达到 320px 后才进入 `visible`，再用 200ms 线性过渡淡入。

这导致用户看到的是“先空等宽度，到 320px 才开始渐显”。新要求是：点击还原后 CUI 内容立即开始渐显，320px 阈值只继续负责布局稳定和交互准入。

本设计补充 `2026-12-18-workspace-restore-cui-fade-design.md`，并取代其中“达到 320px 后才淡入”的透明度策略；旧设计关于 observer 时序、content-box 测量和 Todo Portal 弹层的修复仍然有效。

## 目标

1. 从已提交的全屏状态点击还原后，先建立 `restoring + opacity: 0` 的可绘制基线，再从首个可绘制帧开始以 200ms 线性渐显。
2. 普通 in-flow 模式下，CUI 容器随工作区收缩从 0 自然渐宽，不突然占据 320px。
3. overlay 模式下，工作区不占据 grid，CUI 直接使用完整可用宽度，只播放透明度渐显，不承诺宽度增长动画。
4. 320px 阈值继续控制 `inert` / `aria-hidden` 和最终 `minmax(320px, 1fr)` 布局，但不再控制透明度。
5. 初始非全屏状态直接可见，不播放渐显。
6. `prefers-reduced-motion` 下不使用透明度动画。
7. 快速再次最大化、开始新的还原、卸载组件或会话 shell 不再渲染时，不留下错误的动画帧或透明度状态。

## 方案

采用独立淡入状态，保持布局阶段与视觉阶段解耦：

- 保留 `ConversationPhase = 'hidden' | 'restoring' | 'visible'`，继续表示布局和交互状态。
- 新增独立的对话透明度状态，初始值为 `1`。
- 进入 `hidden` 时取消待执行的动画帧，并将透明度设为 `0`。
- 从已提交全屏状态进入 `restoring` 时，先将透明度设为 `0`，再使用双 `requestAnimationFrame` 建立绘制屏障：第一帧提交并绘制 `restoring + opacity: 0`，第二帧再将透明度设为 `1`，触发 200ms 线性过渡。
- 进入 `visible` 时只更新布局和交互准入，不重置透明度，也不取消动画帧；因此 320px 阈值不会重新开始或截断渐显。
- 若“最大化 → 还原”发生在同一批次且全屏从未提交，则没有可见的全屏帧，直接保持透明度 `1`，不播放还原渐显。
- 组件卸载时取消待执行的动画帧。
- `isSession` 变为 false 时递增 generation、取消待执行帧，并按当前全屏状态复位：全屏时为 `hidden + opacity: 0`，非全屏时为 `visible + opacity: 1`；同时将 `conversationPhaseRef` 同步复位并清空工作区宽度缓存，避免重新进入会话后残留 `restoring + opacity: 0`。

### 动画帧生命周期

使用 restore generation/token 管理异步帧，避免陈旧回调污染新状态：

- 每次开始新的还原、进入全屏、卸载或 shell 不再渲染时，递增 generation 并取消当前待执行帧。
- 双 rAF 回调捕获开始时的 generation；回调执行前若 generation 已变化，直接忽略。
- 只有以下情况取消动画：再次进入全屏、开始新的还原、组件卸载、会话 shell 不再渲染。
- `restoring → visible` 不属于取消条件；即使阈值先于第二个 rAF 命中，透明度仍继续完成。
- 第一帧与第二帧使用同一个待执行帧引用，确保快速切换时能取消尚未执行的下一帧。

### 状态与样式

- `hidden`：`display: none`，透明度为 `0`，不可交互。
- `restoring`：`minmax(0, 1fr) auto`；普通 in-flow 模式容器渐宽，overlay 模式直接使用完整可用宽度；透明度从 `0` 过渡到 `1`；达到 320px 前仍 `inert` / `aria-hidden`。
- `visible`：`minmax(320px, 1fr) auto`，恢复交互；不重置透明度，若第二个 rAF 尚未执行则继续从 `0` 过渡到 `1`，否则保持 `1`。
- pane 持续保留 `transition-opacity duration-200 ease-linear motion-reduce:transition-none`。
- `restoring` / `hidden` 继续使用 `overflow-hidden`；`visible` 使用 `overflow-visible`，保留已迁移的 Todo Portal 弹层能力。
- 会话可见性拆分为 `present`（`restoring | visible`）与 `interactive`（仅 `visible`）。Todo 胶囊在 `present` 时保留 wrapper/trigger 并随 pane 渐显；只有 `interactive` 时才允许 Portal 打开，避免 restoring 期间弹层泄漏。
- `overflow-visible` 不承诺修复所有非 Portal CUI 弹出层；其他弹出层仍受各自祖先裁剪约束，不属于本设计范围。

## 边界情况

- **还原中离开会话页**：`isSession` 变为 false 时取消动画并复位；非全屏重新进入会话页时为 `visible + opacity: 1`，全屏重新进入时为 `hidden + opacity: 0`，不会卡在 `restoring`。
- **快速再次最大化**：递增 generation，取消尚未执行的动画帧，立即隐藏并清零透明度。
- **开始新的还原**：取消上一次尚未完成的双 rAF，重新建立 `opacity: 0` 基线。
- **全屏从未提交**：同一批次内最大化后马上还原，不产生可见全屏帧，因此不播放渐显。
- **提前达到 320px**：交互和最终 grid 立即稳定，但第二个 rAF 不被取消，透明度仍按本次还原的 200ms 过渡完成。
- **工作区在还原中关闭**：宽度归零可立即达到 320px 阈值，透明度继续独立完成。
- **overlay 还原**：工作区对 grid 的布局贡献为 `0`，CUI 第一帧即完整宽度并可能立即达到 320px；仅透明度从 `0` 渐显，不播放宽度增长。
- **reduced motion**：CSS 禁用过渡，第二个 rAF 后透明度直接为 `1`。

## 视觉预期

- `restoring` 阶段的 `overflow-hidden` 会随 pane 变宽逐步裁剪 CUI 内容，因此用户看到的是“渐宽 + 渐显”的复合效果，而不是完整内容的纯淡入；这是预期行为。
- 普通 in-flow 模式下，消息列表、输入框和会话工具栏应随容器扩张自然显露，不在 320px 阈值处突然跳变。
- overlay 模式下没有宽度增长，只应看到完整宽度内容的透明度渐显。
- 进入 `visible` / 可交互阶段后，Todo 详情弹层通过 Portal 渲染且不被会话 pane 裁剪；`restoring` 阶段保持关闭。

## 依赖与提交顺序

- 本设计依赖前置修复：shell 实时读取 `clientWidth`、panel observer 时序、content-box 阈值、`overflow-visible` 以及 Todo Portal 弹层。
- 这些前置改动当前仍在工作区。实施时必须先将它们作为独立修复提交并包含在本 PR 中，再实施本设计的首帧渐显；不能只基于旧 HEAD 实现。
- 若前置修复尚未合入目标分支，本 PR 必须一并包含，不能假设运行时已经存在。

## 影响范围

- `src/components/chat/ChatSessionShell.tsx`
- `src/__tests__/unit/chat-session-shell.test.ts`
- 必要的浏览器动画回归测试
- 本设计文档

不改变 320px 数值、工作区宽度持久化、Tab、终端、文件预览、observer 时序修复或 Todo Portal 弹层。

## 验证

单元测试验证：

1. 初始 `visible` 状态透明度为 `1`，不播放动画。
2. 已提交全屏后还原，`restoring` 首帧透明度为 `0`，第一个 rAF 后仍为 `0`，第二个 rAF 后为 `1`。
3. 达到 320px 时只切换布局与交互状态，不重置透明度，也不取消第二个 rAF。
4. 第二个 rAF 已执行且 320px 阈值尚未命中时，内容应处于渐显中且仍 `inert` / `aria-hidden`；透明度动画的调度不得依赖阈值。
5. 阈值先于第二个 rAF 命中时，动画仍能完成。
6. 快速再次最大化会取消待执行动画帧并隐藏。
7. 全屏从未提交的快速还原不播放渐显。
8. overlay 还原立即达到 320px，但仍先建立透明度基线再渐显。
9. 还原中离开会话页再重新进入，非全屏恢复为 `visible + opacity: 1`，全屏恢复为 `hidden + opacity: 0`。
10. reduced-motion 与 200ms 线性过渡的 CSS 接线保持不变。

真实浏览器/Electron 验证不能只断言 React state，必须采样前几帧计算后的 opacity：

1. 点击还原后第一帧接近 `0`，后续帧单调增加到 `1`，不是瞬间出现。
2. 普通 in-flow 模式下，pane 宽度与 opacity 同时变化，320px 阈值处无跳变。
3. overlay 模式下 pane 宽度不增长，只有 opacity 渐显。
4. 窄 pane 下消息列表、输入框和会话工具栏无明显跳变；进入 `visible` 后 Todo Portal 不被裁剪，`restoring` 阶段保持关闭。
5. 快速再次最大化不会出现残留淡入。
6. 还原中离开会话页再重新进入，不会卡在 `restoring` 或透明不可见状态。
