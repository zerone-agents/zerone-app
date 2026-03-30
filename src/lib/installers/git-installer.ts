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
        return { success: status.installed, version: status.version ?? undefined };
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
        return { success: status.installed, version: status.version ?? undefined };
      } catch (err) {
        return { success: false, error: `安装失败: ${err}` };
      }
    }

    return { success: false, error: `不支持的平台: ${platform}` };
  }
}