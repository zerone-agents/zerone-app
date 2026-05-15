# Windows CLI 工具安装建议 - 实现计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 为 Windows 平台添加 CLI 工具安装建议，包括 Git 安装检测提示和 Windows 安装方法

**Architecture:** 修改 API 路由检测 Git 安装状态，UI 层根据平台和 Git 状态显示提示，为工具目录添加 winget 安装方法

**Tech Stack:** Next.js, React, TypeScript, better-sqlite3, winget

---

## 前置检查

- [ ] 确认当前在 `feat/windows-cli-tools` 分支
- [ ] 运行 `npm run typecheck` 确保无类型错误
- [ ] 运行 `npm run test:unit` 确保测试通过

---

### Task 1: 更新 i18n 文案

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: 在 en.ts 中添加英文文案**

在 `cliTools` 命名空间下添加：

```typescript
'cliTools.gitNotInstalled': 'Git is not installed',
'cliTools.gitInstallGuide': 'Git is required for version control and many AI-assisted workflows. Please download and install Git from the official website.',
'cliTools.downloadGit': 'Download Git for Windows',
```

查找现有 `cliTools` 相关键值的位置（约第 674 行附近），确保新增键值放在合适位置。

**Step 2: 在 zh.ts 中添加中文文案**

```typescript
'cliTools.gitNotInstalled': '未检测到 Git',
'cliTools.gitInstallGuide': 'Git 是版本控制和许多 AI 辅助工作流的必备工具。请从官方网站下载并安装 Git。',
'cliTools.downloadGit': '下载 Windows 版 Git',
```

**Step 3: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "i18n: add Windows Git installation prompts"
```

---

### Task 2: 为工具添加 Windows 安装方法

**Files:**
- Modify: `src/lib/cli-tools-catalog.ts`

**Step 1: 为 FFmpeg 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install ffmpeg', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install ffmpeg', platforms: ['win32'] },
],
```

**Step 2: 为 jq 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install jq', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install jqlang.jq', platforms: ['win32'] },
],
```

**Step 3: 为 Pandoc 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install pandoc', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install --id JohnMacFarlane.Pandoc', platforms: ['win32'] },
],
```

**Step 4: 为 ImageMagick 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install imagemagick', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install ImageMagick.ImageMagick', platforms: ['win32'] },
],
```

**Step 5: 为 Python 3 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install python3', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install Python.Python.3', platforms: ['win32'] },
],
```

**Step 6: 为 Node.js 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install node', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install OpenJS.NodeJS.LTS', platforms: ['win32'] },
],
```

**Step 7: 为 GitHub CLI 添加 winget 方法**

```typescript
installMethods: [
  { method: 'brew', command: 'brew install gh', platforms: ['darwin', 'linux'] },
  { method: 'winget', command: 'winget install GitHub.cli', platforms: ['win32'] },
],
```

**Step 8: 提交**

```bash
git add src/lib/cli-tools-catalog.ts
git commit -m "feat: add Windows winget install methods for CLI tools"
```

---

### Task 3: API 路由添加 Git 检测

**Files:**
- Modify: `src/app/api/cli-tools/installed/route.ts`

**Step 1: 在路由中添加 Git 检测逻辑**

在文件顶部导入 `detectCliTool`：

```typescript
import { detectCliTool } from '@/lib/cli-tools-detect';
```

在路由 handler 中，在返回 JSON 之前添加：

```typescript
const gitInfo = detectCliTool('git');
const hasGit = gitInfo.status !== 'not_installed';
```

在返回的 JSON 中添加 `hasGit` 字段：

```typescript
return NextResponse.json({
  tools: runtimeInfos,
  extra: extraDetected,
  platform: process.platform,
  hasBrew,
  hasGit,
});
```

**Step 2: Commit**

```bash
git add src/app/api/cli-tools/installed/route.ts
git commit -m "feat(api): detect Git installation status on Windows"
```

---

### Task 4: CliToolsManager 组件修改

**Files:**
- Modify: `src/components/cli-tools/CliToolsManager.tsx`

**Step 1: 添加 hasGit 状态**

在 state 声明中添加：

```typescript
const [hasGit, setHasGit] = useState(true);
```

在 `fetchData` 中添加：

```typescript
setHasGit(installedData.hasGit !== false);
```

**Step 2: 添加 Windows Git 提示 UI**

在推荐工具区域的标题下方，Brew 提示之后添加：

```tsx
{/* Git not installed warning - Windows only */}
{!hasGit && platform === 'win32' && (
  <div className="flex items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-muted px-3 py-2.5 mb-3">
    <Warning size={16} className="text-status-warning-foreground shrink-0 mt-0.5" />
    <div className="text-xs text-muted-foreground">
      <p className="font-medium text-foreground mb-1">{t('cliTools.gitNotInstalled')}</p>
      <p>{t('cliTools.gitInstallGuide')}</p>
      <a 
        href="https://git-scm.com/download/win" 
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 mt-2 text-primary hover:underline"
      >
        {t('cliTools.downloadGit')} →
      </a>
    </div>
  </div>
)}
```

**Step 3: 添加 Windows 平台过滤**

修改 `installedCatalogTools` 和 `recommendedTools` 的过滤逻辑：

```typescript
const isToolSupportedOnPlatform = (tool: CliToolDefinition): boolean => {
  // macOS/Linux: show all
  if (platform !== 'win32') return true;
  // Windows: only show tools with Windows install methods
  return tool.installMethods.some(m => m.platforms.includes('win32'));
};

const installedCatalogTools = catalog.filter(t => {
  if (!isToolSupportedOnPlatform(t)) return false;
  const info = getRuntimeInfo(t.id);
  return info && info.status !== 'not_installed';
});

const recommendedTools = catalog.filter(t => {
  if (!isToolSupportedOnPlatform(t)) return false;
  const info = getRuntimeInfo(t.id);
  return !info || info.status === 'not_installed';
});
```

**Step 4: Commit**

```bash
git add src/components/cli-tools/CliToolsManager.tsx
git commit -m "feat(cli-tools): add Windows Git prompt and platform filtering"
```

---

### Task 5: CliToolCard 安装方法过滤

**Files:**
- Modify: `src/components/cli-tools/CliToolCard.tsx`

**Step 1: 过滤可用安装方法**

在组件中，对 `availableMethods` 进行平台过滤：

```typescript
const platformSupportedMethods = tool.installMethods.filter(m => 
  m.platforms.includes(platform as 'darwin' | 'linux' | 'win32')
);
```

将现有的 `availableMethods` 使用改为 `platformSupportedMethods`。

**Step 2: Commit**

```bash
git add src/components/cli-tools/CliToolCard.tsx
git commit -m "feat(cli-tools): filter install methods by platform"
```

---

## 测试验证

### 手动测试清单

- [ ] Windows 平台下只显示支持 Windows 的工具
- [ ] Git 未安装时显示黄色提示框
- [ ] 提示框包含 "Download Git for Windows" 链接
- [ ] Git 已安装时不显示提示框
- [ ] macOS/Linux 平台不受影响，仍显示所有工具
- [ ] 工具卡片上的安装按钮只显示当前平台支持的方法
- [ ] i18n 中英文切换正确

### 运行测试

```bash
npm run typecheck
npm run lint
npm run test:unit
```

---

## 完成检查

- [ ] 所有改动文件已提交
- [ ] 类型检查通过
- [ ] 单元测试通过
- [ ] 无 lint 错误
- [ ] i18n 文案已同步中英文
