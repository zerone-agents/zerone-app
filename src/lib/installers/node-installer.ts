import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n';
import type { DependencyInstaller, DependencyStatus, InstallResult } from './types';
import { downloadFile, DOWNLOAD_URLS } from './download';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

export class NodeInstaller implements DependencyInstaller {
  name = 'node';
  displayName = 'Node.js';

  async checkInstalled(onProgress?: (message: string) => void, locale?: string): Promise<DependencyStatus> {
    try {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate((locale ?? 'en') as Locale, key, params);
      onProgress?.(`[node] ${t('install.node.checking')}`);
      console.log('[node-installer] Running node --version... PATH is:', process.env.PATH);

      let version = '';
      try {
        const { stdout } = await execFileAsync('node', ['--version'], { timeout: 5000 });
        version = stdout.trim().replace('v', '');
      } catch (err) {
        if (process.platform === 'darwin' || process.platform === 'linux') {
          console.log('[node-installer] node not found in current PATH, falling back to login shell...');
          const shell = process.env.SHELL || '/bin/zsh';
          const { stdout } = await execAsync(`${shell} -ilc "node --version"`, { timeout: 10000 });
          // stdout from login shell might contain other logs, we take the last non-empty line
          const lines = stdout.trim().split('\n').filter(Boolean);
          const rawVersion = lines.pop() || '';
          if (!rawVersion.includes('v')) throw new Error(`Invalid version output: ${rawVersion}`);
          version = rawVersion.replace('v', '').trim();

          // Try to patch PATH in background so subsequent checks might be faster
          execAsync(`${shell} -ilc "env"`).then(({ stdout: envOut }) => {
            const pathLine = envOut.split('\n').find(line => line.startsWith('PATH='));
            if (pathLine) process.env.PATH = pathLine.substring(5).trim();
          }).catch(() => { });
        } else {
          throw err;
        }
      }

      onProgress?.(`[node] ${t('install.node.detected', { version })}`);
      console.log(`[node-installer] node version detected: ${version}`);

      const major = parseInt(version.split('.')[0], 10);
      const isSupported = !isNaN(major) && major >= 20;

      if (!isSupported) {
        onProgress?.(`[node] ${t('install.node.unsupportedVersion', { version })}`);
      }

      return { name: this.name, installed: isSupported, version };
    } catch (err) {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate((locale ?? 'en') as Locale, key, params);
      const errorMsg = err instanceof Error ? err.message : String(err);
      onProgress?.(`[node] ${t('install.node.checkFailed', { err: errorMsg })}`);
      console.warn(`[node-installer] checkInstalled failed:`, err);
      return { name: this.name, installed: false, version: null };
    }
  }

  async install(onProgress?: (message: string) => void, locale?: string): Promise<InstallResult> {
    const l = (locale ?? 'zh') as Locale;
    const platform = process.platform;

    if (platform === 'darwin' || platform === 'linux') {
      return this.installViaNodejs(onProgress, l);
    }

    if (platform === 'win32') {
      return this.installViaPortable(onProgress, l);
    }

    return { success: false, error: translate(l, 'install.node.unsupportedPlatform', { platform }) };
  }

  private async installViaNodejs(onProgress?: (message: string) => void, locale: Locale = 'zh'): Promise<InstallResult> {
    onProgress?.(translate(locale, 'install.node.installing'));

    try {
      await execAsync(
        'curl -fsSL https://gitee.com/iamzhihuix/nvm-install-cn/raw/main/install.sh | zsh',
        { timeout: 300000 }
      );

      // nvm 已写入 ~/.zshrc，需要更新当前 Node.js 进程的 PATH 环境变量
      // 使得后续的 checkInstalled 能够立刻检测到 node
      try {
        onProgress?.(translate(locale, 'install.node.reloadingEnv'));
        const shell = process.env.SHELL || '/bin/zsh';
        const { stdout } = await execAsync(`${shell} -ilc "env"`);
        const pathLine = stdout.split('\n').find(line => line.startsWith('PATH='));
        if (pathLine) {
          process.env.PATH = pathLine.substring(5).trim();
          onProgress?.(`[env:reload] Success. PATH updated (length: ${process.env.PATH.length})`);
        } else {
          onProgress?.(`[env:reload] Warning: PATH variable not found in shell env output.`);
        }
      } catch (e) {
        onProgress?.(`[env:reload] Failed to update process PATH: ${e}`);
      }

      // 如果当前在 Electron 渲染进程中，也尝试通知主进程 reload
      try {
        const electronAPI = (globalThis as Record<string, unknown>).electronAPI as
          | { env?: { reload?: () => Promise<unknown> } }
          | undefined;
        await electronAPI?.env?.reload?.();
      } catch {
        // 非 Electron 渲染进程环境忽略
      }

      const status = await this.checkInstalled(onProgress, locale);
      return { success: status.installed, version: status.version ?? undefined };
    } catch (err) {
      return { success: false, error: translate(locale, 'install.node.installFailed', { err: String(err) }) };
    }
  }

  private async installViaPortable(onProgress?: (message: string) => void, locale: Locale = 'zh'): Promise<InstallResult> {
    const cacheDir = path.join(os.homedir(), '.yione', 'cache');
    const nodePackage = path.join(cacheDir, 'node-windows-x64.zip');

    // Download if not cached
    if (!fs.existsSync(nodePackage)) {
      onProgress?.(translate(locale, 'install.node.downloading'));
      try {
        await downloadFile(DOWNLOAD_URLS.nodeWindows, nodePackage, onProgress);
        onProgress?.(translate(locale, 'install.node.downloadComplete'));
      } catch (err) {
        return { success: false, error: translate(locale, 'install.node.downloadFailed', { err: String(err) }) };
      }
    }

    onProgress?.(translate(locale, 'install.node.extracting'));
    const targetDir = path.join(os.homedir(), '.yione', 'node');

    try {
      await execAsync(`powershell -Command "Expand-Archive -Path '${nodePackage}' -DestinationPath '${targetDir}'"`, {
        timeout: 180000
      });

      const nodeExe = path.join(targetDir, 'node.exe');
      if (fs.existsSync(nodeExe)) {
        // 更新当前进程 PATH 以便 checkInstalled 和 Claude CLI 可以立刻用
        process.env.PATH = process.env.PATH + path.delimiter + targetDir;

        // 永久写入 Windows 用户的环境变量
        const psCommand = `$target='${targetDir}'; $path=[Environment]::GetEnvironmentVariable('Path','User'); if ($path -notmatch [regex]::Escape($target)) { [Environment]::SetEnvironmentVariable('Path', $path + ';' + $target, 'User') }`;
        try {
          await execAsync(`powershell -NoProfile -Command "${psCommand}"`);
        } catch (e) {
          onProgress?.(`[node] Failed to set User PATH: ${e}`);
        }

        const { stdout } = await execFileAsync(nodeExe, ['--version']);
        const version = stdout.trim().replace('v', '');
        return { success: true, version };
      }

      return { success: false, error: translate(locale, 'install.node.exeMissing') };
    } catch (err) {
      return { success: false, error: translate(locale, 'install.node.extractFailed', { err: String(err) }) };
    }
  }
}