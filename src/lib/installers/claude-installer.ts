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
      return { success: status.installed, version: status.version ?? undefined };
    } catch (err) {
      return { success: false, error: `安装失败: ${err}` };
    }
  }
}