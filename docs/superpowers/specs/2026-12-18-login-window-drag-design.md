# 登录页全屏窗口拖拽设计

## 目标

让 Electron 未登录页面的所有空白区域都可以拖拽窗口，同时保持浏览器登录、密码登录、重试和初始化设置等交互不受影响。

## 方案

沿用项目现有 `WebkitAppRegion` 规则，不新增状态、事件处理、布局容器或依赖：

- `AuthGuard` 的未登录全屏根容器设置 `WebkitAppRegion: 'drag'`，保留现有 `min-h-screen` 布局。
- `AuthRequiredState` 的登录卡片根容器设置 `WebkitAppRegion: 'no-drag'`，确保卡片内按钮、输入框、表单和文字交互不触发窗口拖拽。
- 未登录页面之外的认证状态检查、provider catalog 同步和成功认证后的子组件渲染保持不变。
- 顶部 macOS 原生窗口控制按钮不由该页面管理，无需修改。

不采用独立透明拖拽层，也不只增加顶部拖拽条；前者增加命中层级复杂度，后者无法覆盖截图中的大面积空白。

## 影响范围

仅修改：

- `src/components/layout/AuthGuard.tsx`
- `src/components/chat/AuthRequiredState.tsx`
- `src/__tests__/unit/builtin-auth-ui.test.ts`

无认证协议、持久化、国际化或 Electron 主进程变更，也无新增错误路径。

## 验证边界

单元测试只保护 `drag` / `no-drag` 的 CSS 接线和 DOM 结构，不自动证明 Electron 原生窗口拖拽行为。先新增真实渲染回归测试，断言：

1. `AuthGuard` 在 signed-out 状态渲染的未登录全屏根容器带有 `data-auth-login-surface`，且 `WebkitAppRegion` 为 `drag`。
2. `data-auth-login-card` 登录卡片是该 surface 的后代，且 `WebkitAppRegion` 为 `no-drag`。
3. 既有登录状态、登录提交和中英文案测试保持通过。

变异检查要求：把 surface 错误改为 `no-drag` 时，渲染断言必须失败，避免只匹配源码字符串。

原生 Electron smoke 需在 `electron:dev` 中验证：

1. 未登录页面中登录卡片以外的空白区域可拖动窗口。
2. “在浏览器中继续”、密码登录输入框、重试和初始化设置按钮仍可正常交互。
3. 登录成功后进入应用，认证后的内容不受登录页拖拽规则影响。

完成后运行登录相关定向测试、改动文件 lint、完整 typecheck 和全量单元测试。
