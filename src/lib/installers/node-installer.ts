import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n';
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

  async install(onProgress?: (message: string) => void, locale?: string): Promise<InstallResult> {
    const l = (locale ?? 'zh') as Locale;
    const platform = process.platform;

    if (platform === 'darwin' || platform === 'linux') {
      return this.installViaNvm(onProgress, l);
    }

    if (platform === 'win32') {
      return this.installViaPortable(onProgress, l);
    }

    return { success: false, error: translate(l, 'install.node.unsupportedPlatform', { platform }) };
  }

  private async installViaNvm(onProgress?: (message: string) => void, locale: Locale = 'zh'): Promise<InstallResult> {
    onProgress?.(translate(locale, 'install.node.installing'));

    try {
      await execAsync(
        'curl -fsSL https://gitee.com/iamzhihuix/nvm-install-cn/raw/main/install.sh | zsh',
        { timeout: 180000 }
      );

      // nvm 已写入 ~/.zshrc，需要让主进程重新加载 login shell env
      // 以便新的 PATH 包含 nvm 注入的 node 路径
      try {
        const electronAPI = (globalThis as Record<string, unknown>).electronAPI as
          | { env?: { reload?: () => Promise<unknown> } }
          | undefined;
        await electronAPI?.env?.reload?.();
      } catch {
        // 非 Electron 环境（单元测试等）忽略
      }

      const status = await this.checkInstalled();
      return { success: status.installed, version: status.version ?? undefined };
    } catch (err) {
      return { success: false, error: translate(locale, 'install.node.installFailed', { err: String(err) }) };
    }
  }

  private async installViaPortable(onProgress?: (message: string) => void, locale: Locale = 'zh'): Promise<InstallResult> {
    const resourcesPath = process.resourcesPath || path.join(process.cwd(), 'build');
    const bundledToolsPath = path.join(resourcesPath, 'bundled-tools');
    const nodePackage = path.join(bundledToolsPath, 'node-windows-x64.zip');

    if (!fs.existsSync(nodePackage)) {
      return { success: false, error: translate(locale, 'install.node.packageMissing', { path: nodePackage }) };
    }

    onProgress?.(translate(locale, 'install.node.extracting'));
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

      return { success: false, error: translate(locale, 'install.node.exeMissing') };
    } catch (err) {
      return { success: false, error: translate(locale, 'install.node.extractFailed', { err: String(err) }) };
    }
  }
}