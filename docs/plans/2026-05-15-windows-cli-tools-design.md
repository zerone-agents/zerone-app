# Windows CLI 工具安装建议设计文档

## 背景

Yi-One 的 CLI 工具管理系统目前主要支持 macOS/Linux 平台（通过 Homebrew），大部分工具在 Windows 平台上没有安装方法。需要在 Windows 平台提供合理的工具安装建议，并针对 Git 提供专门的安装引导。

## 需求

1. **Windows 平台工具过滤**：只显示支持 Windows 的 CLI 工具
2. **Git 安装提示**：Windows 下检测 Git 是否安装，未安装时像 macOS 的 Homebrew 提示一样显示安装引导
3. **提供 Git 安装包下载地址**：引导用户到官网下载安装
4. **为现有工具添加 Windows 安装方法**：通过 winget、scoop 等包管理器

## 设计

### 1. Git 安装提示（核心功能）

**位置**：CLI 工具页面顶部（与 Homebrew 提示相同位置）

**触发条件**：
- 平台为 Windows (`win32`)
- Git 未安装（`git --version` 检测失败）

**UI 组件**：
- 使用 Warning 图标 + 警告色边框背景
- 标题：提示 Git 未安装
- 说明文字：建议安装 Git 的必要性
- 下载链接：跳转到 https://git-scm.com/download/win

**数据流**：
```
/api/cli-tools/installed → 检测 git --version → 返回 hasGit: boolean
→ CliToolsManager 接收 hasGit → 条件渲染提示框
```

### 2. Windows 平台过滤

**工具显示规则**：
- `recommendedTools` 和 `installedCatalogTools` 只包含支持 `win32` 的工具
- 过滤条件：`tool.installMethods.some(m => m.platforms.includes('win32'))`

**安装方法过滤**：
- `CliToolCard` 中的 `availableMethods` 只显示当前平台支持的安装方法

### 3. Windows 安装方法

为现有工具添加 Windows 安装命令：

| 工具 | Windows 安装方法 |
|------|------------------|
| FFmpeg | `winget install ffmpeg` |
| jq | `winget install jqlang.jq` |
| ripgrep | `cargo install ripgrep`（已有） |
| yt-dlp | `pipx install yt-dlp`（已有） |
| Pandoc | `winget install --id JohnMacFarlane.Pandoc` |
| ImageMagick | `winget install ImageMagick.ImageMagick` |
| Python 3 | `winget install Python.Python.3` |
| Node.js | `winget install OpenJS.NodeJS.LTS` |
| GitHub CLI | `winget install GitHub.cli` |

## 改动文件

1. `src/app/api/cli-tools/installed/route.ts` - 添加 Git 检测逻辑，返回 `hasGit`
2. `src/components/cli-tools/CliToolsManager.tsx` - 
   - 接收 `hasGit` 状态
   - 添加 Windows Git 提示 UI
   - 过滤推荐和已安装的工具（只显示支持 Windows 的）
3. `src/components/cli-tools/CliToolCard.tsx` - 过滤安装方法只显示当前平台支持的
4. `src/lib/cli-tools-catalog.ts` - 为各工具添加 `winget` 安装方法
5. `src/i18n/en.ts` 和 `src/i18n/zh.ts` - 添加国际化文案

## 测试要点

1. Windows 平台只显示支持 Windows 的工具
2. Git 未安装时显示提示框
3. Git 已安装时不显示提示框
4. 安装方法只显示支持当前平台的
5. i18n 中英文文案正确显示
