# officecli 集成实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将 officecli 集成到 Yi-One 中，作为 bundled CLI 工具在应用首次启动时自动下载安装。

**Architecture:** 扩展现有 CLI 工具目录（`cli-tools-catalog.ts`）和 AgentInit 流程（`useAgentInit.ts`），新建通用安装器模块（`cli-tools-installer.ts`）处理 CDN 下载和安装。安装时机嵌入 AgentActivationModal 的技能下载流程之后。

**Tech Stack:** Node.js fs/child_process, Next.js API Route, React hooks, better-sqlite3

---

### Task 1: 扩展类型定义

**Files:**
- Modify: `src/types/index.ts:958-992`

**Step 1: 在 `src/types/index.ts` 的 CLI Tools Types 区域中添加 bundled 配置类型**

在 `CliToolDefinition` 接口之前添加新类型，并在 `CliToolDefinition` 中增加 `bundled` 可选字段：

```typescript
export type CliToolArch = 'arm64' | 'x64';

export interface CliToolBundledPlatformPaths {
  arm64?: string;
  x64?: string;
}

export interface CliToolBundledConfig {
  cdnBase: string;
  version: string;
  platforms: Partial<Record<CliToolPlatform, CliToolBundledPlatformPaths>>;
}
```

在 `CliToolDefinition` 末尾（`officialDocsUrl` 之后）添加：
```typescript
  bundled?: CliToolBundledConfig;
```

**Step 2: 运行 typecheck 确认类型正确**

Run: `npm run typecheck`
Expected: PASS（没有破坏现有代码）

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "feat(types): add CliToolBundledConfig for bundled CLI tools"
```

---

### Task 2: 在 CLI 工具目录中添加 officecli 条目

**Files:**
- Modify: `src/lib/cli-tools-catalog.ts:313-321`（文件末尾，`EXTRA_WELL_KNOWN_BINS` 之前）

**Step 1: 在 `CLI_TOOLS_CATALOG` 数组末尾添加 officecli 定义**

```typescript
  {
    id: 'officecli',
    name: 'officecli',
    binNames: ['officecli'],
    summaryZh: 'AI 友好的 Office 文档 CLI，支持创建、编辑、查看 .docx/.xlsx/.pptx',
    summaryEn: 'AI-friendly CLI for Office documents — create, edit, view .docx/.xlsx/.pptx',
    categories: ['document'],
    installMethods: [],
    setupType: 'simple',
    detailIntro: {
      zh: 'officecli 是一个单二进制文件的命令行工具，无需安装 Office 即可创建、编辑和查看 Word、Excel、PowerPoint 文档。支持 L1 读取、L2 DOM 编辑、L3 原始 XML 三层操作模式，完全 AI 友好。',
      en: 'officecli is a single-binary CLI tool for creating, editing, and viewing Word, Excel, and PowerPoint documents without Office installed. Supports L1 read, L2 DOM edit, and L3 raw XML operation modes — fully AI-friendly.',
    },
    useCases: {
      zh: ['创建 Word/Excel/PPT 文档', '编辑文档内容和格式', '提取文档文本和结构', '批量文档处理', '查看文档统计和格式问题'],
      en: ['Create Word/Excel/PPT documents', 'Edit document content and formatting', 'Extract text and structure from documents', 'Batch document processing', 'View document stats and formatting issues'],
    },
    guideSteps: {
      zh: ['应用会自动下载安装 officecli', '安装完成后即可在对话中使用', '让 AI 帮你创建或编辑 Office 文档'],
      en: ['officecli is auto-installed by the app', 'Once installed, use it in conversations', 'Ask AI to create or edit Office documents for you'],
    },
    examplePrompts: [
      { label: 'Create report', promptZh: '用 officecli 创建一个 Word 文档，包含标题和段落', promptEn: 'Use officecli to create a Word document with title and paragraphs' },
      { label: 'Edit slides', promptZh: '用 officecli 修改 PPT 中的文字和颜色', promptEn: 'Use officecli to edit text and colors in a PPT' },
      { label: 'Extract data', promptZh: '用 officecli 从 Excel 中提取特定列的数据', promptEn: 'Use officecli to extract specific column data from Excel' },
    ],
    homepage: 'https://github.com/iOfficeAI/OfficeCLI',
    repoUrl: 'https://github.com/iOfficeAI/OfficeCLI',
    bundled: {
      cdnBase: process.env.OFFICECLI_CDN_BASE || 'https://cdn.zerone.cloud/officecli',
      version: '1.0.0',
      platforms: {
        darwin: { arm64: 'darwin-arm64.tar.gz', x64: 'darwin-x64.tar.gz' },
        linux: { x64: 'linux-x64.tar.gz' },
        win32: { x64: 'win32-x64.zip' },
      },
    },
  },
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/cli-tools-catalog.ts
git commit -m "feat(catalog): add officecli bundled tool entry"
```

---

### Task 3: 创建通用安装器模块

**Files:**
- Create: `src/lib/cli-tools-installer.ts`

**Step 1: 创建 `src/lib/cli-tools-installer.ts`**

```typescript
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { createGunzip } from 'zlib';
import { execSync } from 'child_process';
import { isWindows, getExpandedPath } from './platform';
import type { CliToolDefinition, CliToolArch } from '@/types';

const execFileAsync = promisify(execFile);

function getBinDir(): string {
  return path.join(os.homedir(), '.yione', 'bin');
}

function getArch(): CliToolArch {
  const arch = os.arch();
  return arch === 'arm64' ? 'arm64' : 'x64';
}

function getPlatformKey(): 'darwin' | 'linux' | 'win32' {
  return process.platform as 'darwin' | 'linux' | 'win32';
}

export interface InstallProgress {
  status: 'checking' | 'downloading' | 'installing' | 'verifying' | 'done' | 'skipped' | 'error';
  percent?: number;
  error?: string;
}

export interface EnsureResult {
  installed: boolean;
  version: string | null;
  skipped: boolean;
}

export async function getInstalledBundledVersion(toolId: string): Promise<string | null> {
  const versionFile = path.join(getBinDir(), `.${toolId}-version`);
  try {
    return fs.readFileSync(versionFile, 'utf-8').trim() || null;
  } catch {
    return null;
  }
}

export function isBundledTool(tool: CliToolDefinition): boolean {
  return tool.bundled != null;
}

export async function ensureBundledTool(
  tool: CliToolDefinition,
  onProgress?: (p: InstallProgress) => void
): Promise<EnsureResult> {
  if (!tool.bundled) {
    return { installed: false, version: null, skipped: true };
  }

  const binDir = getBinDir();
  const platform = getPlatformKey();
  const arch = getArch();
  const config = tool.bundled;
  const binName = isWindows ? `${tool.binNames[0]}.exe` : tool.binNames[0];
  const targetPath = path.join(binDir, binName);

  onProgress?.({ status: 'checking' });

  const installedVersion = await getInstalledBundledVersion(tool.id);
  if (installedVersion === config.version && fs.existsSync(targetPath)) {
    onProgress?.({ status: 'skipped' });
    return { installed: true, version: installedVersion, skipped: true };
  }

  const platformPaths = config.platforms[platform];
  if (!platformPaths) {
    onProgress?.({ status: 'error', error: `Platform ${platform} not supported` });
    return { installed: false, version: null, skipped: false };
  }

  const archiveName = platformPaths[arch];
  if (!archiveName) {
    onProgress?.({ status: 'error', error: `Arch ${arch} not supported on ${platform}` });
    return { installed: false, version: null, skipped: false };
  }

  const cdnBase = config.cdnBase.replace(/\/$/, '');
  const downloadUrl = `${cdnBase}/v${config.version}/${archiveName}`;

  onProgress?.({ status: 'downloading', percent: 0 });

  const tmpDir = path.join(os.tmpdir(), `yione-install-${tool.id}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  try {
    const archivePath = path.join(tmpDir, archiveName);
    await downloadFile(downloadUrl, archivePath, (pct) => {
      onProgress?.({ status: 'downloading', percent: pct });
    });

    onProgress?.({ status: 'installing' });

    if (archiveName.endsWith('.tar.gz')) {
      execSync(`tar -xzf "${archivePath}" -C "${tmpDir}"`, { stdio: 'pipe' });
    } else if (archiveName.endsWith('.zip')) {
      execSync(`unzip -o "${archivePath}" -d "${tmpDir}"`, { stdio: 'pipe' });
    }

    const extractedBin = path.join(tmpDir, binName);
    if (!fs.existsSync(extractedBin)) {
      const altBin = path.join(tmpDir, tool.binNames[0]);
      if (fs.existsSync(altBin)) {
        fs.copyFileSync(altBin, targetPath);
      } else {
        throw new Error(`Binary not found in archive: ${binName}`);
      }
    } else {
      fs.copyFileSync(extractedBin, targetPath);
    }

    if (!isWindows) {
      fs.chmodSync(targetPath, 0o755);
    }

    onProgress?.({ status: 'verifying' });

    const version = await verifyBinary(targetPath);

    const versionFile = path.join(binDir, `.${tool.id}-version`);
    fs.writeFileSync(versionFile, config.version, 'utf-8');

    onProgress?.({ status: 'done' });
    return { installed: true, version, skipped: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onProgress?.({ status: 'error', error: msg });
    return { installed: false, version: null, skipped: false };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
}

async function downloadFile(
  url: string,
  dest: string,
  onProgress?: (percent: number) => void
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  }

  const totalBytes = parseInt(response.headers.get('content-length') || '0', 10);
  let receivedBytes = 0;

  if (!response.body) {
    throw new Error('No response body');
  }

  const fileStream = createWriteStream(dest);
  const reader = response.body as unknown as Readable;

  for await (const chunk of reader as AsyncIterable<Buffer>) {
    fileStream.write(chunk);
    receivedBytes += chunk.length;
    if (totalBytes > 0) {
      onProgress?.(Math.round((receivedBytes / totalBytes) * 100));
    }
  }

  fileStream.end();
  await new Promise<void>((resolve, reject) => {
    fileStream.on('finish', resolve);
    fileStream.on('error', reject);
  });
}

async function verifyBinary(binPath: string): Promise<string | null> {
  try {
    const env = { ...process.env, PATH: getExpandedPath() };
    const { stdout, stderr } = await execFileAsync(binPath, ['--version'], {
      timeout: 10000,
      env,
    });
    const text = (stdout || stderr).trim();
    const match = text.split('\n')[0]?.match(/(\d+\.\d+[\w.-]*)/);
    return match ? match[1] : text.split('\n')[0]?.slice(0, 50) || null;
  } catch {
    return null;
  }
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/cli-tools-installer.ts
git commit -m "feat: add cli-tools-installer module for bundled tool download"
```

---

### Task 4: 确保 `~/.yione/bin` 在 PATH 中

**Files:**
- Modify: `src/lib/platform.ts:41-66`（`getExtraPathDirs` 函数）

**Step 1: 在 `getExtraPathDirs` 返回的数组最前面添加 `~/.yione/bin`**

在 `isWindows` 分支和 else 分支的最前面都加上：
```typescript
path.join(home, '.yione', 'bin'),
```

这样 bundled 工具的安装目录会被 `getExpandedPath()` 包含，从而被 `cli-tools-detect.ts` 和 Agent 运行时检测到。

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/platform.ts
git commit -m "feat(platform): add ~/.yione/bin to PATH for bundled tools"
```

---

### Task 5: 扩展 AgentInit 流程

**Files:**
- Modify: `src/hooks/useAgentInit.ts`
- Modify: `src/types/index.ts`（新增 AgentInitStatus）

**Step 1: 在 `useAgentInit.ts` 中增加 bundled 工具安装阶段**

修改思路：
1. 在 `AgentInitStatus` 中增加 `'installing-tools'` 状态
2. 在技能激活完成后（`status: 'activating'` → `status: 'done'` 之间），增加 bundled 工具安装步骤
3. 新增 `toolInstallProgress` 状态字段

更新后的 `useAgentInit.ts` 关键变更：

```typescript
// 新增 import
import { CLI_TOOLS_CATALOG } from '@/lib/cli-tools-catalog';
import { isBundledTool, ensureBundledTool } from '@/lib/cli-tools-installer';
import type { InstallProgress } from '@/lib/cli-tools-installer';

// 扩展 AgentInitStatus
export type AgentInitStatus = 'idle' | 'loading' | 'activating' | 'installing-tools' | 'done' | 'error';

// 扩展 AgentInitState
export interface AgentInitState {
  status: AgentInitStatus;
  agent: RemoteAgent | null;
  completedCount: number;
  totalCount: number;
  error: string | null;
  toolInstallProgress: InstallProgress | null;  // 新增
}
```

在 `run()` 函数中，`await activateAgentSkills(...)` 成功后、`persistActivation` 之后，增加：

```typescript
    // 安装 bundled CLI 工具
    const bundledTools = CLI_TOOLS_CATALOG.filter(isBundledTool);
    if (bundledTools.length > 0) {
      setState((prev) => ({
        ...prev,
        status: 'installing-tools',
        toolInstallProgress: null,
      }));

      for (const tool of bundledTools) {
        await ensureBundledTool(tool, (progress) => {
          setState((prev) => ({
            ...prev,
            toolInstallProgress: progress,
          }));
        });
      }
    }
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/hooks/useAgentInit.ts
git commit -m "feat(agent-init): add installing-tools phase for bundled CLI tools"
```

---

### Task 6: 更新 AgentActivationModal UI

**Files:**
- Modify: `src/components/layout/AgentActivationModal.tsx`

**Step 1: 在 Modal 中增加 `installing-tools` 状态的 UI**

当 `state.status === 'installing-tools'` 时：
- 标题保持"正在配置..."
- 描述显示"正在安装内置工具..."
- 进度条显示下载/安装进度（使用 `state.toolInstallProgress`）

关键修改：在 `state.status === 'loading' || state.status === 'activating'` 的进度条条件中追加 `state.status === 'installing-tools'`。

进度百分比逻辑：
```typescript
const pct = state.status === 'installing-tools'
  ? (state.toolInstallProgress?.percent ?? 0)
  : state.totalCount > 0
    ? Math.round((state.completedCount / state.totalCount) * 100)
    : 0;
```

进度计数文案：
```typescript
state.status === 'installing-tools'
  ? ''  // 或显示工具名
  : state.status === 'activating'
    ? `${state.completedCount}/${state.totalCount}`
    : ''
```

**Step 2: 运行 typecheck 和 lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/layout/AgentActivationModal.tsx
git commit -m "feat(ui): show bundled tool install progress in AgentActivationModal"
```

---

### Task 7: 添加 i18n 翻译

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: 添加 officecli 相关的翻译键**

en.ts 新增：
```typescript
'agents.init.installingTools': 'Installing built-in tools...',
'agents.init.toolReady': 'Built-in tools ready',
```

zh.ts 新增：
```typescript
'agents.init.installingTools': '正在安装内置工具...',
'agents.init.toolReady': '内置工具已就绪',
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(i18n): add translations for bundled tool installation"
```

---

### Task 8: 更新 install API route 支持 bundled 工具手动安装

**Files:**
- Modify: `src/app/api/cli-tools/[id]/install/route.ts`

**Step 1: 在 install route 中增加 bundled 工具的支持**

当请求的工具有 `bundled` 配置时，使用 `ensureBundledTool` 代替 `spawn` 执行安装命令：

```typescript
import { isBundledTool, ensureBundledTool } from '@/lib/cli-tools-installer';

// 在现有逻辑之前添加：
if (isBundledTool(tool)) {
  try {
    const result = await ensureBundledTool(tool);
    if (result.installed) {
      invalidateDetectCache();
      return NextResponse.json({ success: true, version: result.version });
    }
    return NextResponse.json({ error: 'Installation failed' }, { status: 500 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Install failed' },
      { status: 500 }
    );
  }
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/app/api/cli-tools/[id]/install/route.ts
git commit -m "feat(api): support bundled tool manual install via API"
```

---

### Task 9: 更新 cli-tools-context 注入 officecli 信息

**Files:**
- Modify: `src/lib/cli-tools-context.ts`

**Step 1: 确认 `buildCliToolsContext` 会自动包含 officecli**

现有逻辑已经遍历 `CLI_TOOLS_CATALOG`，检测所有工具。因为：
1. `~/.yione/bin` 已加入 PATH（Task 4）
2. officecli 已加入 `CLI_TOOLS_CATALOG`（Task 2）
3. `detectAllCliTools` 会自动检测到它

所以无需修改此文件。只需确认 typecheck 通过。

**Step 2: 运行全量检查**

Run: `npm run typecheck && npm run lint`
Expected: PASS

**Step 3: 如有修改则 commit，否则跳过**

---

### Task 10: 最终验证

**Step 1: 运行完整测试套件**

Run: `npm run test`
Expected: PASS

**Step 2: 运行 lint:colors 检查**

Run: `npm run lint:colors`
Expected: PASS

**Step 3: 最终 commit（如有 lint fix）**

---

## 注意事项

- `bundled.cdnBase` 使用 `process.env.OFFICECLI_CDN_BASE || '默认值'`，构建时 Next.js 会将此内联为字面量，所以环境变量覆盖需要在构建时设置
- 下载使用 `fetch`（Node.js 18+ 内置），不需要额外依赖
- Windows 使用 `.zip`，其他平台使用 `.tar.gz`，解压使用系统自带命令
- 安装失败不阻塞应用启动，AgentInit 流程继续到 `done`
- 版本文件 `.officecli-version` 存储在 `~/.yione/bin/` 中，版本匹配则跳过下载
