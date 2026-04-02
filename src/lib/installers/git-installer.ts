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

    onProgress?.(translate(l, 'install.git.detectingPlatform', { platform, arch }));

    if (platform === 'darwin') {
      return {
        success: false,
        error: translate(l, 'install.git.macOSTutorial' as Parameters<typeof translate>[1])
      };
    }

    if (platform === 'win32') {
      const cacheDir = path.join(os.homedir(), '.yione', 'cache');
      const installerPath = path.join(cacheDir, 'git-windows-x64.exe');

      // Download if not cached
      if (!fs.existsSync(installerPath)) {
        onProgress?.(translate(l, 'install.git.downloading'));
        try {
          await downloadFile(DOWNLOAD_URLS.gitWindows, installerPath, onProgress);
          onProgress?.(translate(l, 'install.git.downloadComplete'));
        } catch (err) {
          return { success: false, error: translate(l, 'install.git.downloadFailed', { err: String(err) }) };
        }
      }

      onProgress?.(translate(l, 'install.git.runningInstaller'));
      try {
        const targetDir = path.join(os.homedir(), '.yione', 'git');
        // Git Portable is a 7z self-extracting archive (SFX). The flags are -y (yes) and -o (output dir)
        await execFileAsync(installerPath, ['-y', `-o${targetDir}`], { timeout: 300000 });

        // Git portable 的核心执行文件在 cmd 目录下（包含较好的 Windows wrapper），或者 bin 目录下
        const gitCmdPath = path.join(targetDir, 'cmd');
        process.env.PATH = process.env.PATH + path.delimiter + gitCmdPath;

        const psCommand = `$target='${gitCmdPath}'; $path=[Environment]::GetEnvironmentVariable('Path','User'); if ($path -notmatch [regex]::Escape($target)) { [Environment]::SetEnvironmentVariable('Path', $path + ';' + $target, 'User') }`;
        try {
          await execAsync(`powershell -NoProfile -Command "${psCommand}"`);
        } catch (e) {
          onProgress?.(`[git] Failed to set User PATH: ${e}`);
        }

        const status = await this.checkInstalled();
        return { success: status.installed, version: status.version ?? undefined };
      } catch (err) {
        return { success: false, error: translate(l, 'install.git.installFailed', { err: String(err) }) };
      }
    }

    return { success: false, error: translate(l, 'install.git.unsupportedPlatform', { platform }) };
  }
}