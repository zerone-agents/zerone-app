# 右工作区 Tab 栏空白区窗口拖拽设计

## 目标

让右工作区顶部 Tab 栏的空白区域可以拖拽 Electron 窗口，包括 Tab 列表中未被 Tab 占用的剩余空间；所有现有点击、键盘导航、滚动和窗口控制行为保持不变。

## 方案

沿用会话工具栏的 `WebkitAppRegion` 规则，不新增状态、事件处理或布局容器：

- `WorkspaceTabBar` 根容器设置 `WebkitAppRegion: 'drag'`，并保留现有 `paddingLeft`。
- 每个 `role="tab"` 的 Tab 设置 `WebkitAppRegion: 'no-drag'`，避免点击、关闭和键盘导航区域被窗口拖拽截获。
- 右侧新建、全屏/还原、收起按钮组设置 `WebkitAppRegion: 'no-drag'`。
- Tab 列表容器不设置 `no-drag`，因此其剩余空白继承根容器的拖拽能力。
- `WindowControls` 已自带 `no-drag`，无需修改。

不采用额外绝对定位拖拽层，也不只给固定 spacer 设置拖拽；前者增加层级复杂度，后者无法覆盖 Tab 列表内的剩余空白。

## 影响范围

仅修改 `src/components/workspace/WorkspaceTabBar.tsx` 及其现有工作区 UI 单元测试。无数据流、持久化、国际化或 Electron 主进程变更，也无新增错误路径。

## 验证

先新增回归测试并确认旧实现失败，再实现样式变更。测试断言：

1. `data-workspace-tab-bar` 根容器为 `drag`，且保留 `paddingLeft` 样式字段。
2. 所有 Tab 为 `no-drag`。
3. 右侧操作按钮组为 `no-drag`。

完成后运行工作区相关单元测试、既有契约测试、lint 和 typecheck。
