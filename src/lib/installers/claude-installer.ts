import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n';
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

  async install(onProgress?: (message: string) => void, locale?: string): Promise<InstallResult> {
    const l = (locale ?? 'zh') as Locale;
    onProgress?.(translate(l, 'install.claude.installing'));

    try {
      await execAsync(
        'npm install -g @anthropic-ai/claude-code --registry=https://registry.npmmirror.com',
        { timeout: 180000 }
      );

      const status = await this.checkInstalled();
      return { success: status.installed, version: status.version ?? undefined };
    } catch (err) {
      return { success: false, error: translate(l, 'install.claude.installFailed', { err: String(err) }) };
    }
  }
}