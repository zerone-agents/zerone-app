import { app } from 'electron';
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
export type AutoStartErrorCode = 'NOT_PACKAGED' | 'PERMISSION_DENIED' | 'PLATFORM_ERROR';

export class AutoStartManager {
  private readonly HIDDEN_FLAG = '--hidden';
  private readonly isPackaged: boolean;
  private readonly isDev: boolean;
  private readonly desktopFileName = 'zerone.desktop';
  private readonly desktopFilePath: string;

  constructor() {
    this.isPackaged = app.isPackaged;
    this.isDev = !this.isPackaged;
    this.desktopFilePath = join(homedir(), '.config', 'autostart', this.desktopFileName);
  }

  /** Was the app launched via OS auto-start? */
  isAutoStartLaunch(): boolean {
    if (this.isDev && process.env.ZERONE_AUTO_START === '1') return true; // dev testing
    if (process.platform === 'darwin') {
      try {
        return app.getLoginItemSettings().wasOpenedAtLogin ?? false;
      } catch {
        return false;
      }
    }
    return process.argv.includes(this.HIDDEN_FLAG);
  }

  /** Enable auto-start at OS level */
  async enable(): Promise<void> {
    if (!this.isPackaged) {
      throw new Error('NOT_PACKAGED');
    }

    // Primary: use Electron API (handles Win/Mac/Linux)
    try {
      const settings: Electron.Settings = { openAtLogin: true };
      if (process.platform !== 'darwin') {
        settings.args = [this.HIDDEN_FLAG];
      }
      app.setLoginItemSettings(settings);

      // On Linux, the Electron API might not work on all desktop environments
      // We'll check if it worked, and if not, fallback to .desktop file
      if (process.platform === 'linux') {
        const isEnabled = await this.isEnabled();
        if (!isEnabled) {
          await this.createDesktopEntry();
        }
      }
    } catch (error) {
      // Fallback for Linux if Electron API fails
      if (process.platform === 'linux') {
        await this.createDesktopEntry();
      } else {
        throw error;
      }
    }
  }

  /** Disable auto-start */
  async disable(): Promise<void> {
    // Primary: use Electron API
    app.setLoginItemSettings({ openAtLogin: false });

    // On Linux: also delete .desktop file if it exists
    if (process.platform === 'linux') {
      try {
        if (existsSync(this.desktopFilePath)) {
          rmSync(this.desktopFilePath);
        }
      } catch (error) {
        console.warn('[AutoStartManager] Failed to remove desktop file:', error);
      }
    }
  }

  /** Check OS-level state (not cache) */
  async isEnabled(): Promise<boolean> {
    if (!this.isPackaged) {
      return false;
    }

    // Primary: Electron API
    try {
      const settings = app.getLoginItemSettings();
      let enabled = settings.openAtLogin;

      // On Linux, check .desktop file if Electron API returns false
      if (process.platform === 'linux' && !enabled) {
        enabled = await this.checkDesktopEntry();
      }

      return enabled;
    } catch {
      // Fallback for Linux
      if (process.platform === 'linux') {
        return await this.checkDesktopEntry();
      }
      throw new Error('PLATFORM_ERROR');
    }
  }

  /** Create .desktop entry for Linux fallback */
  private async createDesktopEntry(): Promise<void> {
    try {
      // Ensure autostart directory exists
      const autostartDir = join(homedir(), '.config', 'autostart');
      if (!existsSync(autostartDir)) {
        mkdirSync(autostartDir, { recursive: true });
      }

      const execPath = process.execPath;
      const escapedExecPath = this.escapeDesktopExec(execPath);

      const desktopContent = `[Desktop Entry]
Version=1.0
Type=Application
Name=Zerone
Comment=Zerone AI Assistant
Exec=${escapedExecPath} --hidden
Terminal=false
Icon=zerone
Categories=Utility;AI;
StartupNotify=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=15
Encoding=UTF-8`;

      writeFileSync(this.desktopFilePath, desktopContent, 'utf-8');
    } catch {
      throw new Error('PERMISSION_DENIED');
    }
  }

  /** Check if .desktop entry exists and is enabled */
  private async checkDesktopEntry(): Promise<boolean> {
    if (!existsSync(this.desktopFilePath)) {
      return false;
    }

    try {
      const content = await import('fs').then(fs =>
        fs.promises.readFile(this.desktopFilePath, 'utf-8')
      );

      // Check for X-GNOME-Autostart-enabled=true
      const enabledMatch = content.match(/X-GNOME-Autostart-enabled=(true|1)/i);
      if (enabledMatch) {
        return true;
      }

      // Also check if it contains our --hidden flag
      const hasHiddenFlag = content.includes('--hidden');
      return hasHiddenFlag;
    } catch {
      return false;
    }
  }

  /** Escape executable path according to Desktop Entry Spec */
  private escapeDesktopExec(path: string): string {
    // Escape space, $, \, ", ', `, ;
    return path.replace(/[ $\\"`';]/g, '\\$&');
  }

  /** Get error code from error message */
  getErrorCode(error: Error): AutoStartErrorCode {
    if (error.message === 'NOT_PACKAGED') {
      return 'NOT_PACKAGED';
    } else if (error.message === 'PERMISSION_DENIED') {
      return 'PERMISSION_DENIED';
    } else {
      return 'PLATFORM_ERROR';
    }
  }
}