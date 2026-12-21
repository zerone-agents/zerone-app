# 右侧多 Tag 工作区重构设计

## 背景

当前会话页右侧由三个彼此独立的状态驱动：文件树、文件预览和终端状态。文件树是右侧区域的主要入口，无法同时表达多个浏览器、终端或文件工作区，也无法支持刷新后按会话恢复完整布局。

代码基线校准后确认：

- `TerminalDrawer` 只有组件定义，全仓库没有挂载点。
- `terminalOpen` 只有状态定义，没有可见 UI 调用 `setTerminalOpen`。
- Electron 终端底层使用 `child_process.spawn + pipe`，不是真实 PTY；`resize()` 当前是空实现。
- `PreviewPanel` 的编辑内容、dirty 状态、文件搜索状态都是组件本地状态，但预览文件、模式、revision 和 discard guard 来自全局单例。
- `ChatFilePanel` 底部同时包含 `SessionGitPanel` 和 `SessionTodoPanel`，Git diff 通过全局 `setPreviewFile(path, 'diff', revision)` 打开。

因此本次不是“把已有底部终端迁移到右侧”，而是：

1. 首次把终端能力接入会话页。
2. 将右侧文件区域重构为多 Tag 工作区。
3. 在终端 Tag 可用前，先完成真实 PTY 与 xterm 终端仿真的前置升级。

## 目标

- 右侧区域支持多个同级 Tag，包括 `file`、`browser` 和 `terminal`。
- 每个 Tag 拥有独立内容和状态，可同时存在多个同类 Tag。
- 文件树只在 `file` Tag 内显示，并可独立收起。
- 在 `file` Tag 中点击不同文件时，只替换当前 Tag 的内容，不自动新建 Tag。
- 通过右侧 `+` 创建新的 Tag。
- 所有已创建 Tag 保持挂载，只隐藏非激活项，以保留编辑内容、滚动位置和终端输出。
- 终端使用真实 PTY 和 xterm 终端仿真，并替代未被使用的旧 `TerminalDrawer` / `terminalOpen` 方案。
- 浏览器首版只提供入口和空状态，不实现真实网页加载。
- 按会话保存并恢复 Tag 布局、激活项、文件选择、diff 状态和布局宽度。
- 会话搜索、记忆和导出保持在右侧操作组；工作区开关仅在右侧工作区收起时显示。
- 保留现有 Git、Todo、记忆和外部预览能力，不产生隐性功能回退。

## 非目标

- 不实现浏览器网页加载、地址栏导航、历史记录、截图或 Agent 接管。
- 不实现改动、看板、侧边聊天等空白面板中的后续能力。
- 不恢复终端历史输出；刷新或重新进入会话后只恢复终端 Tag，并重新建立 PTY。
- 不改变左侧会话列表、聊天消息流和输入区的业务逻辑。
- 不要求同一会话的多个窗口实时同步右侧 Tag 状态。
- 不在本轮扩展浏览器真实浏览能力、浏览器 Agent 接管、SSH 或终端会话分享。

## 已确认的产品决策

- 终端先完成真实 PTY 与 xterm 终端仿真升级，再实现终端 Tag。
- 所有 Tag 保持挂载，非激活项隐藏。
- 文件树、Git diff、记忆入口始终更新应用内文件 Tag；只有用户显式点击“在新窗口打开”时才打开外部预览窗口。
- Git 和 Todo 作为右侧工作区底部的共享面板只挂载一次，横跨工作区全宽；仅激活普通 `file` Tag 时显示，激活浏览器、终端或记忆 Tag 时隐藏但不销毁。
- 记忆入口优先激活已有记忆文件 Tag；不存在时新建一个文件 Tag，不覆盖当前文件。
- 首次进入会话且没有快照时，右侧默认收起；点击工具栏工作区开关后进入空白启动面板。
- 关闭最后一个 Tag 后收起右侧工作区；工具栏入口在收起时可见，展开时隐藏。
- 移除文件树和记忆入口的 hover overlay 预览；工具栏不再显示记忆按钮，记忆入口放到空白启动面板和 `+` 菜单。
- PTY/xterm 前置能力尚未可用，或主进程原生模块加载失败时，隐藏终端入口。
- 显式打开外部预览窗口后，当前文件 Tag 保留原文件，外部窗口只是副本。
- 不迁移旧文件树和旧预览的 `localStorage` 状态；升级后一次性移除旧 key。

## 方案选择

采用统一 Tag 工作区模型：

- `PanelContext` 增加右侧工作区状态和操作方法。
- `RightWorkspacePanel` 成为会话页右侧唯一容器。
- `file`、`browser`、`terminal` 是同级 Tag 类型。
- 每个 Tag 有独立实例和状态，所有实例保持挂载。
- 文件 Tag 复用重构后的 Tab-scoped 预览/编辑组件。
- 终端 Tag 使用升级后的真实 PTY 和 xterm 终端仿真，每个 Tag 使用独立 terminal ID。
- 会话快照保存在本地，切换会话时恢复。

未采用“在现有布尔状态上叠加 Tag”和“新旧面板并存”方案，因为两者都会保留重复状态，无法稳定支持多个同类 Tag。

## 前置任务：真实 PTY 与 xterm 终端仿真

真实 PTY 和 xterm 终端仿真共同构成终端 Tag 的阻塞前置任务，必须独立完成并验证后再启用终端入口。

### 范围

- 将 `electron/terminal-manager.ts` 从 `spawn + pipe` 升级为真实 PTY。
- 使用 `node-pty` 或经过验证的等价原生 PTY 方案。
- 保留现有 IPC 契约：create、write、resize、kill、onData、onExit。
- 支持 macOS、Linux、Windows 的打包与原生依赖。
- 为 PTY 实现真实 `resize(cols, rows)`。
- 将 `TerminalInstance` 从 `ansi-to-react + 单行输入` 升级为 xterm.js 终端渲染。
- 使用 `@xterm/xterm` 和 `@xterm/addon-fit`，让终端尺寸跟随 Tag 内容区变化。
- 更新 `useTerminal`，移除对未挂载底部抽屉和 `terminalOpen` 的依赖。
- 每个终端 Tag 使用独立 terminal ID，并只向自己的 xterm 实例写数据。
- 处理 xterm 的键盘输入、粘贴、滚动、选区、焦点和主题同步。

### 验收标准

- 交互式 shell 能正常启动、输入、退出。
- 调整尺寸后，`tput cols` / `tput lines` 返回新尺寸。
- vim、htop 等全屏程序可以进入、渲染并退出。
- Ctrl+C、Ctrl+D、Tab 补全、方向键历史和粘贴行为正常。
- 终端输出可以滚动和选择复制。
- 关闭 Tag 或退出应用时，对应 PTY 被可靠销毁。
- 非 Electron 环境仍显示终端不可用，不调用 IPC。

### 明确限制

本轮终端目标是基础可用仿真，不实现 SSH、终端会话分享、多路复用、搜索高亮、链接识别或浏览器级终端增强插件。

## 数据模型

### 持久化模型

```ts
type WorkspaceTabKind = "file" | "browser" | "terminal";
type FilePreviewMode = "file" | "diff";

interface FileTabState {
  currentPath: string | null;
  mode: FilePreviewMode;
  revision: string | null;
  treeVisible: boolean;
}

type FileSelection = Pick<FileTabState, "currentPath" | "mode" | "revision">;

interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  state: FileTabState | Record<string, never>;
}

interface WorkspaceSnapshot {
  version: 1;
  open: boolean;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  width: number;
  fileTreeWidth: number;
}
```

### 运行时模型

```ts
interface TerminalRuntimeState {
  terminalId: string;
  connected: boolean;
  exited: boolean;
}
```

`terminalId` 只存在于运行时 registry，不进入 `WorkspaceSnapshot`。刷新后必须重新生成。

### 状态规则

- `id` 在创建 Tag 时生成，并在该 Tag 的整个生命周期内保持不变。
- Tag 顺序即数组顺序。
- `file` Tag 必须保存 `mode` 和 `revision`，以支持 Git diff 恢复。
- 预览、文件选择和 Git diff 使用 `FileSelection` bundle 传递 `currentPath / mode / revision`，由 `createFileSelection` 统一构造普通文件与空选择，避免重复的标量参数组合。
- `browser` 和 `terminal` 的持久化 state 为空对象。
- 文件 Tag 标题优先显示当前文件名，没有文件时显示“文件”；diff 模式显示文件名和 diff 标识，便于与普通预览区分。
- 浏览器和终端标题使用自动编号，例如“浏览器 1”“终端 1”，保证多个同类 Tag 可区分。
- 新建同类 Tag 时取当前现存同类标题中的最大序号加一；不持久化单调计数器，因此删除尾部序号后可能复用（例如现存 1、3 时新建为 4；删除 3 后新建为 2）。
- 首版不实现 Tag 重命名。

## 状态所有权

### AppShell

`AppShell` 继续作为 `PanelContext` 的提供方，负责：

- 当前会话 ID。
- 右侧工作区是否展开。
- 当前会话的 Tag 列表。
- 激活 Tag。
- 工作区宽度和文件内部布局宽度。
- 会话切换时的快照保存与恢复。
- 全局导航确认，汇总所有文件 Tab 的 dirty guard。
- `⌘T / Ctrl+T` 快捷键。

### RightWorkspacePanel

负责：

- Tag 栏渲染、排序、激活、关闭和溢出处理。
- 空白启动面板。
- `+` 类型菜单。
- 全屏/还原与收起控制。
- 保持所有 Tab 内容组件挂载，通过隐藏非激活项控制显示。
- 渲染唯一的 Git/Todo 共享面板：位于右侧工作区底部，横跨工作区全宽；仅在激活普通 `file` Tag 时显示，其他情况下隐藏但不销毁。

### useRightWorkspace / useWorkspaceSessions / useWorkspaceGuards

- `useRightWorkspace` 组合终端能力、reducer dispatch 和公开 controller API，不直接管理快照或 guard registry。
- `useWorkspaceSessions` 管理会话缓存、快照持久化、会话切换和删除事件；切换或删除当前会话时清空 guard registry。
- `useWorkspaceGuards` 管理 Tab-scoped discard guard registry、注册/注销和汇总导航确认。
- 启动面板和 `+` 菜单共用 `buildWorkspaceTabEntries` 生成可用入口，避免类型、可用性和动作定义漂移。
- `workspaceTabLabel` 直接接收 `WorkspaceTab` 判别联合类型，不在运行时强制断言 file state。

### FileWorkspaceTab

负责：

- 当前 Tag 的文件树显示与收起。
- 文件选择后在当前 Tag 内切换。
- 文件预览、编辑和未保存修改守卫。
- 文件搜索状态。
- 当前路径失效时的错误状态。
- 向工作区注册和注销自己的 discard guard。

### BrowserWorkspaceTab

负责：

- 首版浏览器空状态和后续能力入口说明。
- 不加载远程网页。

### TerminalWorkspaceTab

负责：

- 为当前 Tag 创建独立真实 PTY 和 xterm 实例。
- Tag 切换到后台时保持 PTY、xterm 状态和输出 buffer。
- Tag 关闭或会话卸载时销毁 PTY 并释放 xterm 实例。
- 创建失败时提供重试。
- 只在右侧工作区展开且 `activeTabId` 为该终端时创建 PTY、初始化 xterm 尺寸并获取输入焦点。

## Tag 生命周期

### 创建

1. 用户点击 `+`。
2. 面板显示类型菜单：文件、浏览器、记忆、终端。
3. 用户选择类型。
4. 系统生成唯一 Tag ID。
5. 新 Tag 追加到列表末尾并激活。
6. 如果右侧工作区处于收起状态，同时展开工作区。

### 挂载与激活

- 新 Tag 创建后立即挂载并激活。
- 所有已创建 Tag 始终保持挂载。
- 非激活 Tag 使用隐藏方式渲染，不销毁组件状态。
- 工作区整体收起同样只隐藏容器，不卸载 Tag 内容组件。
- 非激活终端或工作区收起时不创建 PTY、不初始化新的 xterm 会话、不抢焦点、不响应输入；已存在的 PTY 保持运行并继续累积输出。
- 非激活或工作区收起时，文件 Tab 不启用 `⌘F` 文件搜索。
- 激活文件 Tag 时恢复其滚动位置、搜索状态和编辑状态。
- 工作区展开并激活终端 Tag 时，如果 PTY 尚未创建则创建并初始化 xterm；如果已存在则只恢复尺寸和焦点。

### 切换

- 点击 Tag 只改变 `activeTabId`。
- 文件 Tag 保留当前路径、模式、revision、文件树状态、编辑内容和滚动位置。
- 终端 Tag 保持连接和输出。
- 浏览器 Tag 保留空状态内容。

### 关闭

- 点击 Tag 的关闭按钮只关闭该 Tag。
- 文件 Tag 存在未保存修改时，先调用该 Tab 自己的 discard guard。
- 终端 Tag 关闭时销毁对应 PTY，并清理运行时 registry。
- 关闭当前激活 Tag 后，优先激活相邻 Tag。
- 关闭最后一个 Tag 后，`activeTabId` 变为 `null`，右侧工作区整体收起。
- 工具栏工作区入口保持可见，用户可重新打开空白启动面板。

## 文件 Tag 与预览重构

### 当前阻塞点

当前 `PreviewPanel` 直接读取全局单例：

- `previewFile`
- `previewMode`
- `previewRevision`
- `previewDiscardGuard`

多个 `PreviewPanel` 同时挂载会互相覆盖状态和 guard，不能直接用于多文件 Tab。

### 重构要求

将 `PreviewPanel` 改为 Tab-scoped 组件，至少接收：

```ts
interface FileTabPreviewProps {
  tabId: string;
  sessionId: string;
  selection: FileSelection;
  baseDir?: string;
  maxWidth: number;
  width: number;
  onWidthChange?: (width: number) => void;
  onOpenExternal: () => void;
  onClose: () => void;
  registerDiscardGuard: (tabId: string, guard: (() => boolean) | null) => void;
}
```

具体要求：

- `PreviewPanel` 不再读取全局 `previewFile / previewMode / previewRevision`。
- 每个文件 Tab 独立持有 `FileSelection` 和 `treeVisible`。
- 每个文件 Tab 独立持有编辑内容、dirty、文件搜索、滚动和视图模式。
- `sessionId` 是安全预览、编辑冲突和请求身份守卫的必需维度；Tab-scoped 预览必须显式接收，不能依赖旧全局单例。
- 每个文件 Tab 保留独立的 `usePreviewOperationIdentity`，防止旧加载、保存或冲突响应覆盖新状态。
- discard guard 按 `tabId` 注册到工作区 registry。
- 关闭指定 Tag 时只检查该 Tag 的 guard。
- 切换会话时汇总检查当前会话所有文件 Tab 的 guard；任一 guard 返回 false 即取消导航。首版可顺序提示，但不得静默丢弃未保存内容。
- `setPreviewFile` 的旧全局自动跳转逻辑不再用于文件树、Git diff 或记忆入口。
- 外部预览窗口只通过用户显式点击“在新窗口打开”触发。
- 打开外部预览窗口不清空当前文件 Tag，也不改变当前 Tag 的编辑状态。

### 文件树

- `file` Tag 的标题初始为“文件”。
- 选择文件后，Tag 栏标题显示文件名；Tag 标题使用与文件名一致的 `text-sm font-medium` 字体。
- 内容区头部不再重复显示文件名，只保留保存、预览/源码、搜索、更多和关闭等操作按钮。
- 文件树只在 `file` Tag 内显示。
- 文件树可见性按 Tag 独立保存；展开时内联占用固定宽度并压缩左侧预览。
- 文件预览宽度由工作区宽度减去文件树宽度自动决定；文件树隐藏时预览自动填满整列。
- 右侧工作区展开/收起使用 200ms 宽度与透明度过渡；收起动画结束后再隐藏，打开时从 0 宽展开。
- 预览头部最右侧提供文件树展开/收起按钮，与保存、更多、关闭等操作同组；工具栏工作区开关在工作区展开时隐藏，工作区收起由 Tag 栏右侧按钮完成。
- 点击文件树中的文件会替换当前 Tag 的 `currentPath`，不会新建 Tag。
- 新建多个 `file` Tag 时，每个 Tag 独立维护自己的当前文件和文件树状态。
- 除记忆入口外，不强制按文件路径去重，多个文件 Tag 可以打开同一路径。
- 非 diff 文件 Tag 的 watcher 保持工作；非激活且未 dirty 的 Tab 可刷新预览，但不得抢焦点。
- 同一路径的某个 Tab 保存后，其他未 dirty Tab 通过 watcher 刷新；其他 dirty Tab 保留本地 buffer，并按 `FileEditConflict` 语义标记冲突，不能被外部变更静默覆盖。
- 文件被删除或路径失效时，Tag 保留，内容区显示不可用状态；用户可以重新从文件树选择文件。

### Git diff

- Git diff 与普通文件共用 `file` Tag。
- 点击工作区 Git 变更文件时，更新当前激活文件 Tab 的 `mode = "diff"`、`revision = null`。
- 点击提交中的文件时，更新当前激活文件 Tab 的 `mode = "diff"`、`revision = commit.hash`。
- 如果当前文件 Tab 有未保存修改，先执行该 Tab 的 discard guard；用户取消则不做任何切换。
- 再次点击相同 diff 时，回到普通文件预览或关闭预览，保持现有交互语义。
- diff 的 `mode` 和 `revision` 随会话快照恢复。

## 浏览器 Tag

首版浏览器 Tag 是已建立入口但尚未接入真实浏览能力的占位工作区：

- 空白启动面板可以选择“浏览器”。
- 浏览器 Tag 可以与其他 Tag 并列、切换和关闭。
- 内容区显示浏览器新标签页空状态，说明后续支持浏览、读取、交互、布局测试和回溯。
- 不渲染远程网页，不保存浏览历史，不连接 Agent 操作。

## 终端 Tag

- `terminal` Tag 是终端能力首次进入会话页的入口。
- 真实 PTY 与 xterm 终端仿真前置任务未完成，或主进程原生模块加载失败时，隐藏终端入口，不展示必然失败的 Tag。
- 每个终端 Tag 使用独立 terminal ID。
- 只有工作区展开且终端 Tag 激活时创建 PTY；已经创建的终端在 Tag 切到后台或工作区收起时保持连接并继续累积输出。
- 关闭 Tag 时调用 Electron terminal kill。
- 会话卸载时销毁该会话创建的所有终端。
- 非 Electron 环境显示终端不可用状态。
- PTY 创建失败时显示错误和重试按钮。
- 刷新后恢复 `terminal` Tag 本身，但重新创建新的 PTY，不恢复历史输出。
- 旧的未挂载 `TerminalDrawer`、`terminalOpen` 和 `setTerminalOpen` 在迁移完成后删除，避免保留第二套无效入口。

## 现有能力兼容矩阵

| 现有能力 | 新模型中的位置 | 行为 |
| --- | --- | --- |
| 文件树 | `file` Tag 内 | 点击文件只切换当前 Tag |
| 文件预览与编辑 | `file` Tab-scoped PreviewPanel | 每个 Tab 独立状态和 guard |
| Git 状态与提交 | 工作区底部共享面板 | 仅激活 `file` Tag 时显示 |
| Git diff | 当前激活 `file` Tag | 保存 `mode` 和 `revision` |
| Todo | 工作区底部共享面板 | 仅激活 `file` Tag 时显示 |
| 记忆入口（启动面板 / `+` 菜单）/ `⌘M` | 文件 Tag | 去重激活，不存在则新建 |
| 外部预览窗口 | 文件 Tab 内显式按钮 | 不再自动跳转，也不清空当前 Tag |
| 文件树 / 记忆 hover overlay | 移除 | 工作区开关只响应点击 |
| 终端 | `terminal` Tag | PTY 与 xterm 前置完成后启用 |
| 浏览器 | `browser` Tag | 首版空状态 |

### Git / Todo 共享面板

- `SessionGitPanel` 和 `SessionTodoPanel` 只挂载一次，位于右侧工作区底部。
- 只有激活 Tag 为普通 `file`（非记忆）时显示。
- 激活浏览器、终端或记忆 Tag 时隐藏，但不销毁 Git/Todo 状态。
- Git diff 始终作用于当前激活文件 Tab。
- Todo 继续读取当前 `sessionId`，不按文件 Tab 隔离。

### 记忆入口

启动面板、`+` 菜单和 `⌘M` 使用同一流程：

1. 计算当前工作区记忆文件路径。
2. 查找已有文件 Tag，按规范化后的绝对路径比较 `currentPath === memoryPath`；统一分隔符，避免 `/` 与 `\` 混用导致重复创建。
3. 如果存在，激活该 Tag。
4. 如果不存在，新建一个 `file` Tag 并加载记忆文件。
5. 确保右侧工作区展开。
6. 不替换任何已有文件 Tag 的内容，因此不会覆盖当前编辑中的文件。
7. projection 返回后重新读取 controller 的 live `sessionId` 与 `state`；A→B→A 往返后也必须基于最新 Tab 列表去重，不能使用请求发起时的快照。

## 顶部工具栏布局

右侧工作区收起时：

- 会话工具栏保持现有结构。
- 搜索按钮位于右侧操作区；记忆入口位于空白启动面板和 `+` 菜单。
- 工作区开关仅在右侧工作区收起时显示，用于展开右侧区域。
- 工作区开关只响应点击，不再触发 hover overlay；记忆入口也不再触发 hover overlay。

右侧工作区展开时：

- 搜索按钮保持在右侧操作区。
- 工具栏工作区开关隐藏；文件预览头部最右侧提供文件树开关，工作区收起由 Tag 栏右侧按钮完成。
- Tag 栏占据顶部右侧区域。
- Tag 栏右侧依次显示：
  - `+`
  - 全屏/还原
  - 收起工作区
- 原有窗口控制保持在最右侧，不被 Tag 栏覆盖。

## 首次打开与空白面板

- 首次进入会话且没有快照时，`open = false`、`tabs = []`。
- 用户点击工具栏工作区开关后，`open = true`，内容区显示空白启动面板。
- 空白启动面板只显示首版已支持能力：文件、浏览器、终端。
- 终端入口受 PTY 与 xterm 前置任务完成状态控制。
- 关闭最后一个 Tag 后，工作区收起；再次点击开关回到空白启动面板。

## 快捷键

- `⌘T / Ctrl+T` 从“切换文件树”改为“切换右侧工作区”。
- 工作区收起时按下快捷键，展开工作区并恢复最后激活 Tag。
- 工作区展开但没有 Tag 时，显示空白启动面板。
- 工作区展开且有 Tag 时，再次按下快捷键收起工作区，但不关闭 Tag。
- 首版不为文件、浏览器、终端分别分配新快捷键。
- 现有 `⌘B`、`⌘E`、`⌘F`、`⌘M`、`⌘K` 保持不变。
- 文件搜索 `⌘F` 只对当前激活、工作区展开且可搜索的 `file` Tag 生效。
- 非激活或工作区收起的文件 Tab 必须禁用 `useFileSearchShortcut`，即使其组件仍保持挂载。

## 尺寸与响应式

### 工作区宽度

- 正常工作区默认宽度为 `640px`，便于同时展示文件树和预览。
- 工作区最小宽度为 `320px`。
- 工作区最大宽度为：
  `viewportWidth - 实际左侧栏宽度 - 会话最小宽度 320px - 24px`。
- 当可用宽度不足以容纳最小工作区时，工作区以覆盖层打开，不压缩聊天区。
- 用户拖拽后的正常宽度按会话保存。
- 进入全屏时隐藏会话区，并忽略会话最小宽度限制；工作区占满左侧栏之外的全部空间。还原时恢复会话区和正常宽度。
- 全屏按钮使用向外箭头，还原按钮使用向内箭头；收起或关闭工作区时退出全屏。
- 左侧栏收起时，全屏 Tag 栏为左上角固定的展开侧栏/新建会话按钮留出基础间距；这两个固定按钮的层级高于 hover 覆盖层，保持可见可点；覆盖层展开时不改变 Tag 位置，直接覆盖 Tag。
- 全屏宽度不覆盖正常宽度快照。

### 文件 Tag 内部布局

- 文件树和 Git 树默认宽度 `220px`，最小 `192px`，最大为当前工作区宽度的 60%。窗口变窄时优先遵守比例上限，保留已保存的宽度。
- 右侧工作区展开时，右上角的开关使用高亮的 `duotone` 图标。收起工作区后恢复常规样式。树的显隐不影响工作区开关。
- 两棵树的开关都使用 `TreeView` 图标。展开时高亮并使用 `duotone`，收起时使用 `regular`。
- 文件树展开/收起使用 200ms 宽度与透明度过渡；隐藏时保持挂载但设置 `inert` 和 `aria-hidden`，保留树状态。
- 文件树可见时，预览操作行横跨预览与文件树两列，操作按钮停在最右侧；文件树搜索和内容下移到下一行。
- 文件树隐藏时，预览已填满整列，操作行回到预览列内。
- 记忆 Tab 标题显示“记忆”，不渲染预览操作行、文件树或共享面板。
- 预览宽度由工作区可用宽度减去展开中的文件树宽度派生，不作为独立持久化状态。
- `fileTreeWidth` 是会话级共享布局偏好，不按 Tab 独立保存。
- 文件树是否可见按 Tag 独立保存。
- 文件树始终内联展开；工作区宽度不足时压缩左侧预览，不使用覆盖层。
- 不再因选择文件自动收起文件树。

## 持久化

- 快照按会话 ID 隔离，使用 `localStorage` 的 `zerone:right-workspace:<sessionId>` key 保存。
- 快照版本为 `version: 1`。
- 保存内容包括：
  - 工作区展开状态
  - Tag 列表和类型
  - 激活 Tag
- 工作区正常宽度
- 文件树宽度
  - 文件 `currentPath / mode / revision / treeVisible`
- `terminalId`、PTY 状态、编辑 buffer、滚动位置和文件搜索状态不进入快照。
- 会话切换时先保存旧会话快照，再读取新会话快照。
- 没有快照时，右侧工作区默认收起且没有 Tag。
- 持久化数据读取时必须校验：
  - `version` 必须为 `1`。
  - Tag 类型只接受 `file`、`browser`、`terminal`。
  - Tag ID 必须唯一。
  - `activeTabId` 必须指向存在的 Tag，否则回退到第一个 Tag 或 `null`。
  - 文件 `mode` 只接受 `file` 或 `diff`。
  - 所有宽度必须为有限数值，并限制在允许范围内。
- 数据损坏、版本不支持、结构不合法或反序列化失败时，回退到默认空白状态，不影响聊天页面。
- 首次使用新工作区快照时，不迁移旧文件树和旧预览状态，并一次性移除旧 key：`zerone:file-tree-open`、`zerone:file-tree-width`、`zerone:preview-width`、全局 `zerone:preview-file`，以及按前缀枚举出的所有 `zerone:preview-open:*`、`zerone:preview-file:*`。
- `localStorage` 写失败或配额不足时，保留当前内存状态并静默失败，不阻塞 UI。
- 会话永久删除成功后，删除该会话的工作区快照 key；删除失败时保留 key。

## 可访问性

- Tag 栏使用 `role="tablist"`，每个 Tag 使用 `role="tab"`。
- 内容区使用 `role="tabpanel"`，并与对应 Tab 通过 `aria-controls` / `aria-labelledby` 关联。
- 支持左右方向键切换 Tag，`Home` / `End` 跳到首尾。
- 关闭按钮必须具有可访问名称，例如“关闭 文件 A”。
- 非激活 Tag 内容必须从无障碍树和键盘 Tab 顺序中移除。
- `+` 类型菜单、全屏/还原和收起按钮都必须有可访问名称。
- `+` 菜单打开时触发按钮保持激活态，菜单与项目现有下拉菜单样式一致；点击菜单外部自动收起。
- 空白启动面板的入口使用语义化按钮，不仅依赖图标。

## 国际化

所有新增用户可见文案必须同时提供中文和英文键值，至少包括：

- 右侧工作区
- 新建 Tag
- 文件
- 浏览器
- 终端
- 空白启动说明
- 浏览器空状态说明
- 终端不可用
- 终端创建失败
- 终端已退出
- 重新创建终端
- 重试
- 文件不可用
- diff 标识
- 收起文件树
- 展开文件树
- 关闭 Tag
- 全屏
- 还原
- 关闭指定 Tag

不得在组件中硬编码用户可见文案。

## 错误处理

- 文件路径失效：保留 Tag，显示不可用状态，不自动关闭。
- 未保存修改：切换文件、关闭对应 Tab 或离开会话前沿用对应 guard。
- 应用内路由导航统一经过 `AppRouter` facade；facade 在调用 Next Router 前确认，拒绝时不进入 router commit，不向路由层抛异常，也不读取或修改 `window.next.router` 调试全局。
- 内部链接统一使用 `AppLink`；程序化内部跳转（如 composer 的 Manage skills）也必须走同一 facade，不使用 `window.location.href` 或全局 click capture，避免 Link 二次确认。
- 异步动作（fork、创建会话、归档当前会话）先取得绑定目标 URL/路径前缀、操作类型与来源路由的 approval record，等待完成后由 facade 消费；record 不按 microtask 过期，URL 匹配允许尾斜杠、查询参数顺序与 hash 等规范化差异。根路径前缀 `/` 匹配同源任意路径，非根前缀只匹配同源后代；导航被拒绝或 facade 返回 `false` 时动作状态必须复位。
- 异步 approval 同时绑定 caller generation：来源会话/路由切换或调用组件卸载时使 approval 失效、abort pending 请求，并在每个 await 后忽略 stale completion；旧请求返回后不得更新业务状态、通知或导航，也不得绕过新来源的 dirty guard。
- scoped async request 在开始时捕获实时 URL route，并在每次活性检查时重新比对；即使 React 的 `usePathname` / `sessionId` 尚未提交，URL 已切换的旧 completion 也必须先于副作用被判为 stale。通用 `useScopedAsyncRequest` 独立于导航 approval；`useScopedNavigationRequest` 只负责包装 approval，caller liveness 由 hook 独占，外部只能传入目标与操作类型。
- 归档操作串行执行：任一归档 pending 时禁用所有归档入口并拒绝新请求；列表更新使用函数式 `filter`，避免请求期间其他列表变化被旧闭包覆盖。旧 completion 不得清除新请求的 loading。非当前会话 archive 不导航，但仍使用同一 scoped async request 生命周期，来源切换或卸载后不得更新列表、通知或清队列。
- `HistoryUpdater` 阶段的 `pushState / replaceState` 只做历史索引标记与追踪，不再作为确认边界，避免 URL 已提交而 UI 被拒绝造成 desync。
- Back/Forward 优先通过 Navigation API 取消，并把本次批准索引/URL 传递给后续 `popstate`，避免二次确认。
- 不支持 Navigation API 时，仅在有可靠索引或方向提示时逆转 `popstate`，覆盖守卫安装前创建的历史条目和程序化 `history.back / forward / go`。
- 无 Navigation API、无可靠索引且无方向提示时，History API 无法非破坏性逆转；此时明确允许 traversal，不重写目标条目、不弹无法兑现的拒绝确认。Electron/Chromium 的 Navigation API 路径仍完整取消 dirty traversal。
- 历史守卫安装器持有显式生命周期：新安装先 dispose 旧代际，cleanup 恢复原 property descriptor；HMR 旧 cleanup 不得移除新代际 wrapper。
- 终端创建失败：显示错误和重试按钮，不留下半连接状态。
- PTY/xterm 前置能力不可用或主进程原生模块加载失败：隐藏终端入口，不创建终端 Tag。
- 终端退出：保留同一 Tag 和标题，显示退出状态；用户可重新创建时重置该 Tab 的运行时 registry 并生成新的 terminal ID。
- 持久化损坏：静默回退到默认空白状态。
- 持久化写失败：保留内存状态，不阻塞 UI。
- 非 Electron 终端：显示不可用说明，不尝试调用 IPC。

## 测试策略

### PTY 与 xterm 前置测试

- 交互式 shell 启动、输入和退出。
- resize 后 `tput cols` / `tput lines` 更新。
- vim、htop 等全屏程序可以进入、渲染和退出。
- xterm 正确处理 ANSI 颜色、清屏、光标移动和全屏切换。
- xterm 输入、粘贴、滚动和选区复制正常。
- 多 PTY 实例互不串扰。
- kill 后进程、xterm 和 IPC 状态清理。

### 单元测试

- Tag 创建、激活、关闭和排序。
- 关闭最后一个 Tag 后自动收起工作区。
- 会话快照序列化、反序列化、版本校验和损坏数据回退。
- `terminalId` 不进入快照，恢复时重新生成。
- 会话切换时保存旧快照、恢复新快照。
- 文件选择只更新当前 Tab，不新增 Tag。
- 文件 `mode` 和 `revision` 正确持久化。
- 宽度校验、全屏正常宽度保存和恢复。
- 持久化写失败不改变内存状态。
- 旧文件树和旧预览 key 被一次性移除，不迁移到新快照。
- 恢复快照后，新建同类 Tag 使用现存最大序号加一；不持久化单调计数器，删除尾部序号后可能复用。
- Router facade 拒绝时 Next Router 不被调用；异步 approval 等待后仍只确认一次。
- fork 在服务端 POST 前取得 approval；确认拒绝时不发请求，facade 拒绝后 loading 状态复位。
- fork/create/archive 的 approval 绑定来源路由/session 与 caller generation；POST pending 期间切换来源或卸载组件时 approval 失效、请求 abort，stale completion 不更新状态、不通知、不导航。
- 实时 URL 先于 React 来源提交变化时，fork/create/archive 的 stale completion 不得触发通知、列表更新或清队列；归档操作串行执行，pending 时禁用所有归档入口，列表更新使用函数式 `filter`，旧 completion 不得清除新请求 loading；非当前 archive 也覆盖来源切换/卸载生命周期。
- 同类 Tab 编号按现存最大序号加一；删除尾部序号后允许复用（例如现存 1、3 时新建为 4，删除 3 后新建为 2）。
- approval 绑定目标 URL/操作类型，canonical URL 匹配与错误目标回退确认；根路径前缀接受同源任意路径。
- Navigation API traversal 批准后 `popstate` 不重复确认。
- 无方向提示的历史 traversal 不调用 `replaceState`，完整 entries 保持不变。
- HMR 重新安装只保留一代历史 wrapper，旧 cleanup 不影响新代际，最终恢复原 property descriptor。
- composer Manage skills 通过 facade 导航，不接受整文档跳转；拒绝时保留 popover 和 dirty Tab 状态。
- Tab kind registry 拥有创建、解析、序列化和标签逻辑；unknown kind 拒绝解析，unknown runtime kind 不进入 renderer。
- Tab renderer 对 kind 做穷尽分派并使用 `never` 检查；新增 kind 时缺少 handler 或 renderer 会导致编译失败，不得回退到 terminal。

### 组件测试

- 空白启动面板只显示首版支持入口。
- `+` 类型菜单创建正确类型。
- 文件树在 `file` Tab 内显示，在其他 Tab 内不显示。
- 文件树收起和展开状态按 Tab 独立保存。
- 非激活文件 Tab 的未保存内容和滚动位置保留。
- 非激活文件 Tab 不响应 `⌘F`。
- 同一路径的多个文件 Tab 各自保留状态；保存后未 dirty Tab 刷新，dirty Tab 进入冲突状态。
- 关闭非激活 dirty Tab 时只检查该 Tab 的 guard。
- 切换会话时检查所有 dirty Tab。
- Git diff 更新当前文件 Tab 的 `mode` 和 `revision`。
- 记忆入口去重激活已有 Tab，不存在时新建 Tab。
- 搜索按钮始终位于右侧操作区；记忆入口位于启动面板和 `+` 菜单。
- 文件树和记忆入口不再触发 hover overlay，工作区开关只响应点击。
- 外部预览窗口打开后，当前文件 Tag 和编辑状态保持不变。
- PTY/xterm 能力不可用或原生模块加载失败时，终端入口隐藏。
- Git/Todo 只在激活文件 Tab 时显示，且只挂载一次。

### Electron 手工验证

- 多个终端 Tag 同时存在且输入互不串扰。
- 工作区收起时，未创建的终端不创建 PTY；已创建的终端保持运行并继续累积输出。
- Tab 切换后终端进程和输出保留。
- 关闭终端 Tag 后 PTY 被销毁。
- 刷新页面后恢复终端 Tag 并重新建立 PTY。
- 非 Electron 环境显示终端不可用。
- 外部预览窗口只通过显式按钮打开。

### 回归重点

- 会话切换和新建会话。
- 左侧栏 `⌘B`。
- 会话重命名 `⌘E`。
- 记忆入口 `⌘M`。
- 会话搜索和文件搜索 `⌘F`。
- 全局搜索 `⌘K`。
- 文件预览、编辑、保存和回滚。
- Git 状态、提交 diff 和 Todo。
- 旧文件树 hover overlay 已移除，不再出现重复侧边预览。
- 窗口控制与 macOS 拖拽区域。

## 实施顺序

1. 完成真实 PTY 与 xterm 终端仿真前置升级并验证。
2. 建立工作区状态模型、快照校验、旧 key 清理和会话切换生命周期。
3. 重构 `PreviewPanel` 为 Tab-scoped 组件，保留 `sessionId`、operation identity 和 guard registry。
4. 实现 `RightWorkspacePanel`、Tag 栏、空白面板和全挂载隐藏机制。
5. 实现文件、浏览器、终端 Tag，并按终端能力可用性隐藏入口。
6. 迁移 Git/Todo 共享面板和 Git diff。
7. 迁移记忆入口和顶部工具栏布局，移除文件树/记忆 hover overlay。
8. 删除未使用的旧终端入口、旧 overlay 状态和旧全局预览状态。
9. 补齐国际化、无障碍和测试。

## 实施边界

实施应集中在会话页右侧区域和终端基础设施：

- 扩展 `PanelContext` 和 `AppShell` 的工作区状态。
- 新增 `RightWorkspacePanel` 及三类 Tag 组件。
- 调整 `ChatSessionShell` 的右侧布局。
- 调整 `ChatToolbar` 的按钮位置和快捷键说明。
- 移除文件树和记忆按钮的 hover overlay，以及 `ChatSessionShell` 中对应的旧 overlay 渲染。
- 重构 `PreviewPanel` 和相关预览状态。
- 迁移 `SessionGitPanel`、`SessionTodoPanel`、记忆入口和 Git diff。
- 删除旧终端入口、旧 overlay 状态、旧全局预览状态和旧 `localStorage` key。
- 升级 Electron terminal manager 为真实 PTY，并将终端渲染升级为 xterm.js。
- 更新中英文文案和对应测试。

不应顺带重构左侧导航、消息流、任务中心、看板或文件服务 API。
