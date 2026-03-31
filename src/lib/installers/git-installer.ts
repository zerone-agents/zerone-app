import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n';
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

  async install(onProgress?: (message: string) => void, locale?: string): Promise<InstallResult> {
    const l = (locale ?? 'zh') as Locale;
    const platform = process.platform;
    const arch = process.arch;
    const resourcesPath = process.resourcesPath || path.join(process.cwd(), 'build');
    const bundledToolsPath = path.join(resourcesPath, 'bundled-tools');

    onProgress?.(translate(l, 'install.git.detectingPlatform', { platform, arch }));

    if (platform === 'darwin') {
      const gitPackage = arch === 'arm64'
        ? 'git-macos-arm64.tar.gz'
        : 'git-macos-x64.tar.gz';
      const packagePath = path.join(bundledToolsPath, gitPackage);

      if (!fs.existsSync(packagePath)) {
        return { success: false, error: translate(l, 'install.git.packageMissing', { path: packagePath }) };
      }

      onProgress?.(translate(l, 'install.git.extracting'));
      const targetDir = path.join(os.homedir(), '.local', 'git');

      try {
        await execFileAsync('tar', ['-xzf', packagePath, '-C', targetDir]);
        onProgress?.(translate(l, 'install.git.complete'));
        const status = await this.checkInstalled();
        return { success: status.installed, version: status.version ?? undefined };
      } catch (err) {
        return { success: false, error: translate(l, 'install.git.extractFailed', { err: String(err) }) };
      }
    }

    if (platform === 'win32') {
      const installerPath = path.join(bundledToolsPath, 'git-windows-x64.exe');
      if (!fs.existsSync(installerPath)) {
        return { success: false, error: translate(l, 'install.git.packageMissing', { path: installerPath }) };
      }

      onProgress?.(translate(l, 'install.git.runningInstaller'));
      try {
        await execFileAsync(installerPath, ['/VERYSILENT', '/NORESTART'], { timeout: 120000 });
        const status = await this.checkInstalled();
        return { success: status.installed, version: status.version ?? undefined };
      } catch (err) {
        return { success: false, error: translate(l, 'install.git.installFailed', { err: String(err) }) };
      }
    }

    return { success: false, error: translate(l, 'install.git.unsupportedPlatform', { platform }) };
  }
}