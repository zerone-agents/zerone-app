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
      return this.installViaNvm(onProgress);
    }

    if (platform === 'win32') {
      return this.installViaPortable(onProgress);
    }

    return { success: false, error: `不支持的平台: ${platform}` };
  }

  private async installViaNvm(onProgress?: (message: string) => void): Promise<InstallResult> {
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
      return { success: status.installed, version: status.version ?? undefined };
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