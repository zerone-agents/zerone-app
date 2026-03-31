import { exec } from 'child_process';
import { promisify } from 'util';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n';
import type { DependencyInstaller, DependencyStatus, InstallResult } from './types';
import { findClaudeBinary, getClaudeVersion, invalidateClaudePathCache } from '../platform';

const execAsync = promisify(exec);

export class ClaudeInstaller implements DependencyInstaller {
  name = 'claude';
  displayName = 'Claude CLI';

  async checkInstalled(): Promise<DependencyStatus> {
    try {
      const binPath = findClaudeBinary();
      if (!binPath) {
        return { name: this.name, installed: false, version: null };
      }
      const version = await getClaudeVersion(binPath);
      if (!version) {
        return { name: this.name, installed: false, version: null };
      }
      return { name: this.name, installed: true, version };
    } catch {
      return { name: this.name, installed: false, version: null };
    }
  }

  async install(onProgress?: (message: string) => void, locale?: string): Promise<InstallResult> {
    const l = (locale ?? 'zh') as Locale;
    onProgress?.(translate(l, 'install.claude.installing'));

    try {
      onProgress?.(l === 'en' ? 'Running npm install for @anthropic-ai/claude-code...' : '开始通过 npm 安装 @anthropic-ai/claude-code...');
      await execAsync(
        'npm install -g @anthropic-ai/claude-code --registry=https://registry.npmmirror.com',
        { timeout: 180000 }
      );

      onProgress?.(l === 'en' ? 'Installation completed, verifying installation status...' : '安装执行完成，正在验证安装状态...');
      invalidateClaudePathCache();
      const status = await this.checkInstalled();
      return { success: status.installed, version: status.version ?? undefined };
    } catch (err) {
      return { success: false, error: translate(l, 'install.claude.installFailed', { err: String(err) }) };
    }
  }
}