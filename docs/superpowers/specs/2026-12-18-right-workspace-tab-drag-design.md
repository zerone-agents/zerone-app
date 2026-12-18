# 右工作区 Tab 栏空白区窗口拖拽设计

## 目标

让右工作区顶部 Tab 栏的空白区域可以拖拽 Electron 窗口，包括 Tab 列表中未被 Tab 占用的剩余空间；所有现有点击、键盘导航、滚动和窗口控制行为保持不变。

## 方案

沿用会话工具栏的 `WebkitAppRegion` 规则，并将可拖拽空白与滚动容器分离：

- `WorkspaceTabBar` 根容器设置 `WebkitAppRegion: 'drag'`，并保留现有 `paddingLeft`。
- Tab 列表包在一个 `flex-1 self-stretch` 伸缩容器内；滚动列表自身始终设置 `WebkitAppRegion: 'no-drag'`，不再占据 `flex-1`。
- 滚动列表后方放置 `data-workspace-tab-drag-spacer`，使用 `flex-1 self-stretch` 并继承根容器的 `drag`；Tab 较少时由它提供完整高度的空白拖拽区，Tab 溢出时宽度收缩为 0。
- 每个 `role="tab"` 的 Tab 设置 `WebkitAppRegion: 'no-drag'`，避免点击、关闭和键盘导航区域被窗口拖拽截获。
- 右侧新建、全屏/还原、收起按钮组设置 `WebkitAppRegion: 'no-drag'`。
- `WindowControls` 已自带 `no-drag`，无需修改。

不采用动态切换列表 app-region 的方案：那会在 Tab 数量变化后留下短暂错误命中状态，也可能依赖平台对 drag region 内 wheel 事件的处理差异。将 spacer 移出滚动容器可让滚动命中路径始终确定。

## 影响范围

仅修改 `src/components/workspace/WorkspaceTabBar.tsx` 及其现有工作区 UI 单元测试。无数据流、持久化、国际化或 Electron 主进程变更，也无新增错误路径。

## 验证边界

单元测试只保护 `drag` / `no-drag` 的 CSS 接线和 DOM 结构，不自动证明 Electron 原生窗口拖拽行为。测试断言：

1. `data-workspace-tab-bar` 根容器为 `drag`，且保留 `paddingLeft` 样式字段。
2. `role="tablist"` 滚动列表为 `no-drag`，且不是 `flex-1`。
3. `data-workspace-tab-drag-spacer` 位于列表外、`aria-hidden`、使用 `flex-1`，且不是 `no-drag`。
4. 所有 Tab 为 `no-drag`。
5. 右侧操作按钮组为 `no-drag`。

原生 Electron smoke 需在 `electron:dev` 中验证：

1. Tab 较少时，可从列表后的空白 spacer 拖动窗口。
2. 打开足够多 Tab 使列表溢出后，在 Tab 间隙或列表空白处使用滚轮/触控板，`scrollLeft` 正常变化。
3. 溢出时 Tab 点击、关闭、键盘导航和右侧按钮仍正常。
4. 窗口控制按钮仍正常。
