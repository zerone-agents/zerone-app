# Yi-One 依赖安装向导设计

> 创建日期：2026-03-30

## 背景

Yi-One 是一个 Codex 的桌面 GUI 客户端，依赖三个外部工具：
- **Git**: 版本控制，Claude 某些功能需要
- **Node.js**: npm 安装 Claude CLI 的前置依赖
- **Claude CLI**: 核心依赖，应用无法正常工作

**目标用户**：非技术用户，期望开箱即用体验
**网络环境**：国内用户，需要镜像/代理才能访问部分国外资源

## 设计决策

### 方案选择

经过 brainstorming，选择**分步安装向导**方案：

- 每次启动检测依赖状态
- 缺少任一工具时弹出向导
- 用户可选择"跳过"，稍后在设置中重新检查

### 各工具安装策略

| 工具 | macOS/Linux | Windows |
|-----|-------------|---------|
| **Git** | 内置安装包 | 内置 Git for Windows 安装包 |
| **Node.js** | nvm + gitee镜像 | 内置 Node.js portable |
| **Claude CLI** | npm 淘宝镜像 | npm 淘宝镜像 |

**安装命令**：

```bash
# macOS/Linux Node.js
curl -o- https://gitee.com/mirrors/nvm/raw/v0.40.3/install.sh | bash
\. "$HOME/.nvm/nvm.sh"
nvm install 22

# Claude CLI (所有平台)
npm install -g @anthropic-ai/claude-code --registry=https://registry.npmmirror.com
```

### 内置资源

```
build/bundled-tools/
├── git-macos-arm64.tar.gz     # ~50MB
├── git-macos-x64.tar.gz       # ~50MB
├── git-windows-x64.exe        # ~60MB (Git for Windows installer)
├── node-windows-x64.zip       # ~80MB (Node.js portable)
```

**包体积增量**：
- macOS: ~50MB (仅Git)
- Windows: ~140MB (Git + Node.js)

## 用户界面设计

### 安装向导页面布局

```
┌─────────────────────────────────────────┐
│  Yi-One依赖检查                    │
├─────────────────────────────────────────┤
│  ✅ Git                已安装/未安装     │
│  ✅ Node.js            已安装/未安装     │
│  ✅ Claude CLI         已安装/未安装     │
├─────────────────────────────────────────┤
│  [安装缺少的工具]  [跳过，稍后安装]      │
└─────────────────────────────────────────┤
│  安装进度/日志区域                       │
└─────────────────────────────────────────┤
```

**交互流程**：
1. 显示三项依赖检测状态（图标+文字）
2. 未安装项显示红色警告图标，已安装显示绿色成功图标
3. 点击"安装缺少的工具"按钮，依次安装未安装的项
4. 安装过程中显示进度条和日志输出
5. 安装完成后自动刷新检测状态

### 触发时机

- 每次启动应用时检测
- 缺少任一工具时弹出向导
- 用户可在"设置 > 依赖检查"中手动触发

## 技术架构

### 新增组件

```
src/
├── components/
│   └── setup-wizard/
│       ├── SetupWizard.tsx       # 主向导页面
│       ├── DependencyCheck.tsx   # 单项检测组件
│       ├── InstallProgress.tsx   # 安装进度组件
│       └── index.ts              # 导出入口
│
├── lib/
│   ├── dependency-manager.ts     # 依赖检测与安装编排
│   └── installers/
│       ├── git-installer.ts      # Git 安装器
│       ├── node-installer.ts     # Node.js 安装器
│       ├── claude-installer.ts   # Claude CLI 安装器
│       └── types.ts              # 安装器接口定义
│
├── app/
│   └── setup/page.tsx            # 设置向导页面路由
```

### 安装器接口

```typescript
interface DependencyInstaller {
  name: string;
  checkInstalled(): Promise<boolean>;
  getVersion?(): Promise<string | null>;
  install(): Promise<InstallResult>;
}

interface InstallResult {
  success: boolean;
  error?: string;
  version?: string;
}
```

### electron-builder.yml 新增配置

```yaml
extraResources:
  - from: build/bundled-tools/
    to: bundled-tools/
    filter: ["**/*"]
```

## 实施计划

详见 `docs/exec-plans/active/dependency-installation-wizard.md`