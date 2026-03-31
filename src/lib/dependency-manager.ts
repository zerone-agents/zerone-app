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

  async installMissing(onProgress?: (name: string, message: string) => void, locale?: string): Promise<InstallResult[]> {
    const statuses = await this.checkAll();
    const missing = this.installers.filter(i =>
      !statuses.find(s => s.name === i.name && s.installed)
    );

    const results: InstallResult[] = [];
    for (const installer of missing) {
      const msg = locale === 'en' ? `Starting installation for ${installer.displayName}...` : `开始安装 ${installer.displayName}...`;
      onProgress?.(installer.name, msg);
      const result = await installer.install((msg) => onProgress?.(installer.name, msg), locale);
      results.push(result);
    }

    return results;
  }

  hasMissing(statuses: DependencyStatus[]): boolean {
    return statuses.some(s => !s.installed);
  }
}

export const dependencyManager = new DependencyManager();