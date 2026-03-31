# 依赖安装向导实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 为 Yi-One 添加依赖安装向导，在首次启动时检测并引导用户安装 Git、Node.js、Claude CLI。

**Architecture:** 创建 SetupWizard 组件和安装器模块，使用内置安装包 + npm 淘宝镜像的方式安装依赖。向导页面在每次启动时检测，缺少工具时弹出。

**Tech Stack:** React + TypeScript + Electron + node:test

---

## Task 1: 创建安装器类型定义

**Files:**
- Create: `src/lib/installers/types.ts`

**Step 1: 创建类型定义文件**

```typescript
export interface DependencyStatus {
  name: string;
  installed: boolean;
  version: string | null;
}

export interface InstallResult {
  success: boolean;
  error?: string;
  version?: string;
}

export interface DependencyInstaller {
  name: string;
  displayName: string;
  checkInstalled(): Promise<DependencyStatus>;
  install(onProgress?: (message: string) => void): Promise<InstallResult>;
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/installers/types.ts
git commit -m "feat: add installer types definition"
```

---

## Task 2: 创建 Git 安装器

**Files:**
- Create: `src/lib/installers/git-installer.ts`
- Create: `src/__tests__/unit/git-installer.test.ts`

**Step 1: 编写测试**

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GitInstaller } from '../../lib/installers/git-installer';

describe('GitInstaller', () => {
  const installer = new GitInstaller();

  describe('checkInstalled', () => {
    it('returns installed status with version when git exists', async () => {
      const status = await installer.checkInstalled();
      assert.ok(typeof status.installed === 'boolean');
      if (status.installed) {
        assert.ok(status.version, 'Version should be present when installed');
      }
    });
  });

  describe('name and displayName', () => {
    it('has correct name', () => {
      assert.equal(installer.name, 'git');
    });
    it('has correct displayName', () => {
      assert.equal(installer.displayName, 'Git');
    });
  });
});
```

**Step 2: 运行测试确认失败**

Run: `npx tsx --test src/__tests__/unit/git-installer.test.ts`
Expected: FAIL - module not found

**Step 3: 实现安装器**

```typescript
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { DependencyInstaller, DependencyStatus, InstallResult } from './types';

const execFileAsync = promisify(execFile);

export class GitInstaller implements DependencyInstaller {
  name = 'git';
  displayName = 'Git';

  async checkInstalled(): Promise<DependencyStatus> {
    try {
      const { stdout } = await execFileAsync('git', ['--version'], { timeout: 5000 });
      const version = stdout.trim().replace('git version ', '');
      return { name: this.name, installed: true, version };
    } catch {
      return { name: this.name, installed: false, version: null };
    }
  }

  async install(onProgress?: (message: string) => void): Promise<InstallResult> {
    const platform = process.platform;
    const arch = process.arch;
    const resourcesPath = process.resourcesPath || path.join(process.cwd(), 'build');
    const bundledToolsPath = path.join(resourcesPath, 'bundled-tools');

    onProgress?.(`检测平台: ${platform} ${arch}`);

    if (platform === 'darwin') {
      const gitPackage = arch === 'arm64'
        ? 'git-macos-arm64.tar.gz'
        : 'git-macos-x64.tar.gz';
      const packagePath = path.join(bundledToolsPath, gitPackage);

      if (!fs.existsSync(packagePath)) {
        return { success: false, error: `Git 安装包不存在: ${packagePath}` };
      }

      onProgress?.(`解压 Git 安装包...`);
      const targetDir = path.join(os.homedir(), '.local', 'git');

      try {
        await execFileAsync('tar', ['-xzf', packagePath, '-C', targetDir]);
        onProgress?.(`Git 安装完成`);
        const status = await this.checkInstalled();
        return { success: status.installed, version: status.version };
      } catch (err) {
        return { success: false, error: `解压失败: ${err}` };
      }
    }

    if (platform === 'win32') {
      const installerPath = path.join(bundledToolsPath, 'git-windows-x64.exe');
      if (!fs.existsSync(installerPath)) {
        return { success: false, error: `Git 安装包不存在: ${installerPath}` };
      }

      onProgress?.(`运行 Git for Windows 安装器...`);
      try {
        await execFileAsync(installerPath, ['/VERYSILENT', '/NORESTART'], { timeout: 120000 });
        const status = await this.checkInstalled();
        return { success: status.installed, version: status.version };
      } catch (err) {
        return { success: false, error: `安装失败: ${err}` };
      }
    }

    return { success: false, error: `不支持的平台: ${platform}` };
  }
}
```

**Step 4: 运行测试确认通过**

Run: `npx tsx --test src/__tests__/unit/git-installer.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/installers/git-installer.ts src/__tests__/unit/git-installer.test.ts
git commit -m "feat: add Git installer with bundled packages"
```

---

## Task 3: 创建 Node.js 安装器

**Files:**
- Create: `src/lib/installers/node-installer.ts`
- Create: `src/__tests__/unit/node-installer.test.ts`

**Step 1: 编写测试**

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NodeInstaller } from '../../lib/installers/node-installer';

describe('NodeInstaller', () => {
  const installer = new NodeInstaller();

  describe('checkInstalled', () => {
    it('returns installed status with version when node exists', async () => {
      const status = await installer.checkInstalled();
      assert.ok(typeof status.installed === 'boolean');
      if (status.installed) {
        assert.ok(status.version, 'Version should be present when installed');
      }
    });
  });

  describe('name and displayName', () => {
    it('has correct name', () => {
      assert.equal(installer.name, 'node');
    });
    it('has correct displayName', () => {
      assert.equal(installer.displayName, 'Node.js');
    });
  });
});
```

**Step 2: 运行测试确认失败**

Run: `npx tsx --test src/__tests__/unit/node-installer.test.ts`
Expected: FAIL - module not found

**Step 3: 实现安装器**

```typescript
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { DependencyInstaller, DependencyStatus, InstallResult } from './types';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

export class NodeInstaller implements DependencyInstaller {
  name = 'node';
  displayName = 'Node.js';

  async checkInstalled(): Promise<DependencyStatus> {
    try {
      const { stdout } = await execFileAsync('node', ['--version'], { timeout: 5000 });
      const version = stdout.trim().replace('v', '');
      return { name: this.name, installed: true, version };
    } catch {
      return { name: this.name, installed: false, version: null };
    }
  }

  async install(onProgress?: (message: string) => void): Promise<InstallResult> {
    const platform = process.platform;

    if (platform === 'darwin' || platform === 'linux') {
      return this.installViaNodejs(onProgress);
    }

    if (platform === 'win32') {
      return this.installViaPortable(onProgress);
    }

    return { success: false, error: `不支持的平台: ${platform}` };
  }

  private async installViaNodejs(onProgress?: (message: string) => void): Promise<InstallResult> {
    onProgress?.('下载 nvm 安装脚本...');

    try {
      await execAsync(
        'curl -o- https://gitee.com/mirrors/nvm/raw/v0.40.3/install.sh | bash',
        { timeout: 60000 }
      );

      onProgress?.('安装 Node.js 22...');
      const nvmPath = path.join(os.homedir(), '.nvm', 'nvm.sh');
      await execAsync(`source "${nvmPath}" && nvm install 22`, {
        timeout: 180000,
      });

      const status = await this.checkInstalled();
      return { success: status.installed, version: status.version };
    } catch (err) {
      return { success: false, error: `nvm 安装失败: ${err}` };
    }
  }

  private async installViaPortable(onProgress?: (message: string) => void): Promise<InstallResult> {
    const resourcesPath = process.resourcesPath || path.join(process.cwd(), 'build');
    const bundledToolsPath = path.join(resourcesPath, 'bundled-tools');
    const nodePackage = path.join(bundledToolsPath, 'node-windows-x64.zip');

    if (!fs.existsSync(nodePackage)) {
      return { success: false, error: `Node.js 安装包不存在: ${nodePackage}` };
    }

    onProgress?.('解压 Node.js portable...');
    const targetDir = path.join(os.homedir(), '.local', 'node');

    try {
      await execAsync(`powershell -Command "Expand-Archive -Path '${nodePackage}' -DestinationPath '${targetDir}'"`, {
        timeout: 60000
      });

      const nodeExe = path.join(targetDir, 'node.exe');
      if (fs.existsSync(nodeExe)) {
        const { stdout } = await execFileAsync(nodeExe, ['--version']);
        const version = stdout.trim().replace('v', '');
        return { success: true, version };
      }

      return { success: false, error: '解压后未找到 node.exe' };
    } catch (err) {
      return { success: false, error: `解压失败: ${err}` };
    }
  }
}
```

**Step 4: 运行测试确认通过**

Run: `npx tsx --test src/__tests__/unit/node-installer.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/installers/node-installer.ts src/__tests__/unit/node-installer.test.ts
git commit -m "feat: add Node.js installer with nvm (macOS/Linux) and portable (Windows)"
```

---

## Task 4: 创建 Claude CLI 安装器

**Files:**
- Create: `src/lib/installers/claude-installer.ts`
- Create: `src/__tests__/unit/claude-installer.test.ts`

**Step 1: 编写测试**

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeInstaller } from '../../lib/installers/claude-installer';

describe('ClaudeInstaller', () => {
  const installer = new ClaudeInstaller();

  describe('checkInstalled', () => {
    it('returns installed status', async () => {
      const status = await installer.checkInstalled();
      assert.ok(typeof status.installed === 'boolean');
    });
  });

  describe('name and displayName', () => {
    it('has correct name', () => {
      assert.equal(installer.name, 'claude');
    });
    it('has correct displayName', () => {
      assert.equal(installer.displayName, 'Claude CLI');
    });
  });
});
```

**Step 2: 运行测试确认失败**

Run: `npx tsx --test src/__tests__/unit/claude-installer.test.ts`
Expected: FAIL - module not found

**Step 3: 实现安装器**

```typescript
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import type { DependencyInstaller, DependencyStatus, InstallResult } from './types';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export class ClaudeInstaller implements DependencyInstaller {
  name = 'claude';
  displayName = 'Claude CLI';

  async checkInstalled(): Promise<DependencyStatus> {
    try {
      const { stdout } = await execFileAsync('claude', ['--version'], { timeout: 5000 });
      const version = stdout.trim();
      return { name: this.name, installed: true, version };
    } catch {
      return { name: this.name, installed: false, version: null };
    }
  }

  async install(onProgress?: (message: string) => void): Promise<InstallResult> {
    onProgress?.('通过 npm 淘宝镜像安装 Claude CLI...');

    try {
      await execAsync(
        'npm install -g @anthropic-ai/claude-code --registry=https://registry.npmmirror.com',
        { timeout: 180000 }
      );

      const status = await this.checkInstalled();
      return { success: status.installed, version: status.version };
    } catch (err) {
      return { success: false, error: `安装失败: ${err}` };
    }
  }
}
```

**Step 4: 运行测试确认通过**

Run: `npx tsx --test src/__tests__/unit/claude-installer.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/installers/claude-installer.ts src/__tests__/unit/claude-installer.test.ts
git commit -m "feat: add Claude CLI installer with npm mirror"
```

---

## Task 5: 创建依赖管理器

**Files:**
- Create: `src/lib/dependency-manager.ts`
- Create: `src/__tests__/unit/dependency-manager.test.ts`

**Step 1: 编写测试**

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DependencyManager } from '../../lib/dependency-manager';

describe('DependencyManager', () => {
  const manager = new DependencyManager();

  describe('getInstallers', () => {
    it('returns all installers in correct order', () => {
      const installers = manager.getInstallers();
      assert.equal(installers.length, 3);
      assert.equal(installers[0].name, 'git');
      assert.equal(installers[1].name, 'node');
      assert.equal(installers[2].name, 'claude');
    });
  });

  describe('checkAll', () => {
    it('returns status for all dependencies', async () => {
      const statuses = await manager.checkAll();
      assert.equal(statuses.length, 3);
      for (const status of statuses) {
        assert.ok(typeof status.installed === 'boolean');
      }
    });
  });
});
```

**Step 2: 运行测试确认失败**

Run: `npx tsx --test src/__tests__/unit/dependency-manager.test.ts`
Expected: FAIL - module not found

**Step 3: 实现管理器**

```typescript
import type { DependencyInstaller, DependencyStatus, InstallResult } from './installers/types';
import { GitInstaller } from './installers/git-installer';
import { NodeInstaller } from './installers/node-installer';
import { ClaudeInstaller } from './installers/claude-installer';

export class DependencyManager {
  private installers: DependencyInstaller[] = [
    new GitInstaller(),
    new NodeInstaller(),
    new ClaudeInstaller(),
  ];

  getInstallers(): DependencyInstaller[] {
    return this.installers;
  }

  async checkAll(): Promise<DependencyStatus[]> {
    const results = await Promise.all(
      this.installers.map(i => i.checkInstalled())
    );
    return results;
  }

  async installMissing(onProgress?: (name: string, message: string) => void): Promise<InstallResult[]> {
    const statuses = await this.checkAll();
    const missing = this.installers.filter(i => 
      !statuses.find(s => s.name === i.name && s.installed)
    );

    const results: InstallResult[] = [];
    for (const installer of missing) {
      onProgress?.(installer.name, `开始安装 ${installer.displayName}...`);
      const result = await installer.install((msg) => onProgress?.(installer.name, msg));
      results.push(result);
    }

    return results;
  }

  hasMissing(statuses: DependencyStatus[]): boolean {
    return statuses.some(s => !s.installed);
  }
}

export const dependencyManager = new DependencyManager();
```

**Step 4: 运行测试确认通过**

Run: `npx tsx --test src/__tests__/unit/dependency-manager.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/dependency-manager.ts src/__tests__/unit/dependency-manager.test.ts
git commit -m "feat: add dependency manager to orchestrate installers"
```

---

## Task 6: 创建依赖检测组件

**Files:**
- Create: `src/components/setup-wizard/DependencyCheck.tsx`

**Step 1: 创建组件**

```typescript
'use client';

import { Check, X, Loader } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import type { DependencyStatus } from '@/lib/installers/types';

interface DependencyCheckProps {
  status: DependencyStatus;
  isInstalling?: boolean;
}

export function DependencyCheck({ status, isInstalling }: DependencyCheckProps) {
  return (
    <div className="flex items-center gap-3 py-2">
      <div className="flex-shrink-0">
        {isInstalling ? (
          <Loader className="size-5 animate-spin text-primary" />
        ) : status.installed ? (
          <Check className="size-5 text-green-500" />
        ) : (
          <X className="size-5 text-red-500" />
        )}
      </div>
      <div className="flex-1">
        <span className="font-medium">{status.name}</span>
        {status.version && (
          <span className="ml-2 text-xs text-muted-foreground">
            v{status.version}
          </span>
        )}
      </div>
      <div className="flex-shrink-0">
        <span
          className={cn(
            'text-xs px-2 py-0.5 rounded',
            isInstalling && 'bg-primary/10 text-primary',
            status.installed && !isInstalling && 'bg-green-500/10 text-green-600',
            !status.installed && !isInstalling && 'bg-red-500/10 text-red-600'
          )}
        >
          {isInstalling ? '安装中...' : status.installed ? '已安装' : '未安装'}
        </span>
      </div>
    </div>
  );
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/setup-wizard/DependencyCheck.tsx
git commit -m "feat: add DependencyCheck component for status display"
```

---

## Task 7: 创建安装进度组件

**Files:**
- Create: `src/components/setup-wizard/InstallProgress.tsx`

**Step 1: 创建组件**

```typescript
'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

interface LogEntry {
  name: string;
  message: string;
}

interface InstallProgressProps {
  logs: LogEntry[];
  className?: string;
}

export function InstallProgress({ logs, className }: InstallProgressProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [logs]);

  if (logs.length === 0) return null;

  return (
    <div
      ref={containerRef}
      className={cn(
        'bg-muted/50 rounded-lg p-3 h-48 overflow-y-auto font-mono text-xs',
        className
      )}
    >
      {logs.map((log, i) => (
        <div key={i} className="flex gap-2">
          <span className="text-muted-foreground">[{log.name}]</span>
          <span>{log.message}</span>
        </div>
      ))}
    </div>
  );
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/setup-wizard/InstallProgress.tsx
git commit -m "feat: add InstallProgress component for log display"
```

---

## Task 8: 创建安装向导主组件

**Files:**
- Create: `src/components/setup-wizard/SetupWizard.tsx`
- Create: `src/components/setup-wizard/index.ts`

**Step 1: 创建主组件**

```typescript
'use client';

import { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { SpinnerGap } from '@/components/ui/icon';
import { DependencyCheck } from './DependencyCheck';
import { InstallProgress } from './InstallProgress';
import { dependencyManager } from '@/lib/dependency-manager';
import type { DependencyStatus } from '@/lib/installers/types';

interface LogEntry {
  name: string;
  message: string;
}

interface SetupWizardProps {
  onComplete?: () => void;
  onSkip?: () => void;
}

export function SetupWizard({ onComplete, onSkip }: SetupWizardProps) {
  const [statuses, setStatuses] = useState<DependencyStatus[]>([]);
  const [checking, setChecking] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [installingName, setInstallingName] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const checkDependencies = useCallback(async () => {
    setChecking(true);
    try {
      const results = await dependencyManager.checkAll();
      setStatuses(results);
    } catch (e) {
      setError(`检测失败: ${e}`);
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    checkDependencies();
  }, [checkDependencies]);

  const handleInstall = async () => {
    setInstalling(true);
    setError(null);
    setLogs([]);

    try {
      await dependencyManager.installMissing((name, message) => {
        setInstallingName(name);
        setLogs(prev => [...prev, { name, message }]);
      });

      await checkDependencies();

      const newStatuses = await dependencyManager.checkAll();
      if (!dependencyManager.hasMissing(newStatuses)) {
        onComplete?.();
      }
    } catch (e) {
      setError(`安装失败: ${e}`);
    }

    setInstalling(false);
    setInstallingName(null);
  };

  const hasMissing = dependencyManager.hasMissing(statuses);

  return (
    <div className="flex flex-col gap-4 p-6 max-w-md mx-auto">
      <div className="text-center">
        <h2 className="text-lg font-semibold">Yi-One 依赖检查</h2>
        <p className="text-sm text-muted-foreground mt-1">
          以下工具是 Yi-One 正常运行所必需的
        </p>
      </div>

      {checking ? (
        <div className="flex items-center justify-center py-8">
          <SpinnerGap className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {statuses.map(status => (
              <DependencyCheck
                key={status.name}
                status={status}
                isInstalling={installing && installingName === status.name}
              />
            ))}
          </div>

          {error && (
            <div className="bg-red-500/10 text-red-600 rounded-lg p-2 text-sm">
              {error}
            </div>
          )}

          <InstallProgress logs={logs} />

          <div className="flex gap-2 mt-4">
            {hasMissing && !installing && (
              <Button onClick={handleInstall} className="flex-1">
                安装缺少的工具
              </Button>
            )}
            {!installing && (
              <Button variant="outline" onClick={onSkip} className="flex-1">
                跳过，稍后安装
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
```

**Step 2: 创建导出文件**

```typescript
export { SetupWizard } from './SetupWizard';
export { DependencyCheck } from './DependencyCheck';
export { InstallProgress } from './InstallProgress';
```

**Step 3: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/components/setup-wizard/SetupWizard.tsx src/components/setup-wizard/index.ts
git commit -m "feat: add SetupWizard main component"
```

---

## Task 9: 创建 Setup 页面路由

**Files:**
- Create: `src/app/setup/page.tsx`

**Step 1: 创建页面**

```typescript
'use client';

import { useRouter } from 'next/navigation';
import { SetupWizard } from '@/components/setup-wizard';

export default function SetupPage() {
  const router = useRouter();

  const handleComplete = () => {
    router.push('/chat');
  };

  const handleSkip = () => {
    router.push('/chat');
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <SetupWizard onComplete={handleComplete} onSkip={handleSkip} />
    </div>
  );
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/app/setup/page.tsx
git commit -m "feat: add setup page route"
```

---

## Task 10: 添加启动时检测逻辑

**Files:**
- Modify: `src/app/chat/page.tsx`

**Step 1: 添加启动检测**

```typescript
'use client';

import { Suspense, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SpinnerGap } from "@/components/ui/icon";
import { SettingsLayout } from "@/components/settings/SettingsLayout";
import { dependencyManager } from "@/lib/dependency-manager";

export default function SettingsPage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    async function checkDependencies() {
      const statuses = await dependencyManager.checkAll();
      if (dependencyManager.hasMissing(statuses)) {
        router.push('/setup');
      } else {
        setChecking(false);
      }
    }
    checkDependencies();
  }, [router]);

  if (checking) {
    return (
      <div className="flex h-full items-center justify-center">
        <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
        </div>
      }
    >
      <SettingsLayout />
    </Suspense>
  );
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/app/chat/page.tsx
git commit -m "feat: add startup dependency check in chat page"
```

---

## Task 11: 更新 electron-builder 配置

**Files:**
- Modify: `electron-builder.yml`

**Step 1: 添加内置工具配置**

在 `extraResources` 部分添加：

```yaml
extraResources:
  # ...existing entries...
  - from: build/bundled-tools/
    to: bundled-tools/
    filter: ["**/*"]
```

**Step 2: Commit**

```bash
git add electron-builder.yml
git commit -m "feat: add bundled-tools to electron-builder extraResources"
```

---

## Task 12: 创建内置工具目录结构

**Files:**
- Create: `build/bundled-tools/.gitkeep`
- Create: `build/bundled-tools/README.md`

**Step 1: 创建目录和说明文件**

```markdown
# Bundled Tools

此目录存放内置的依赖安装包。

## 需要准备的文件

### macOS
- `git-macos-arm64.tar.gz` - Git for macOS ARM64
- `git-macos-x64.tar.gz` - Git for macOS Intel

### Windows
- `git-windows-x64.exe` - Git for Windows installer
- `node-windows-x64.zip` - Node.js portable (Windows)

## 下载来源

- Git macOS: https://git-scm.com/download/mac
- Git Windows: https://git-scm.com/download/win
- Node.js: https://nodejs.org/dist/latest-v22.x/ (选择 zip archive)
```

**Step 2: Commit**

```bash
git add build/bundled-tools/
git commit -m "feat: add bundled-tools directory with README"
```

---

## Task 13: 运行完整测试

**Step 1: 运行所有测试**

Run: `npm run test`
Expected: PASS

**Step 2: 运行 lint**

Run: `npm run lint`
Expected: PASS

---

## Task 14: 验证 UI

**Step 1: 启动开发服务器**

Run: `npm run dev`

**Step 2: 访问 setup 页面**

Open: `http://localhost:3000/setup`

Expected: 显示依赖检查界面，列出 Git、Node.js、Claude CLI 状态