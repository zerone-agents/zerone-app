import { app } from 'electron';

export type AutoStartErrorCode = 'NOT_PACKAGED' | 'PERMISSION_DENIED' | 'PLATFORM_ERROR';

export class AutoStartManager {
  private readonly HIDDEN_FLAG = '--hidden';
  private readonly isPackaged: boolean;
  private readonly isDev: boolean;

  constructor() {
    this.isPackaged = app.isPackaged;
    this.isDev = !this.isPackaged;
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
    if (process.platform === 'win32') {
      return process.argv.includes(this.HIDDEN_FLAG);
    }
    return false;
  }

  /** Enable auto-start at OS level */
  async enable(): Promise<void> {
    if (!this.isPackaged) {
      throw new Error('NOT_PACKAGED');
    }
    if (process.platform === 'linux') {
      throw new Error('PLATFORM_ERROR');
    }

    const settings: Electron.Settings = { openAtLogin: true };
    if (process.platform === 'win32') {
      settings.args = [this.HIDDEN_FLAG];
    }
    app.setLoginItemSettings(settings);
  }

  /** Disable auto-start */
  async disable(): Promise<void> {
    if (process.platform === 'linux') return;
    app.setLoginItemSettings({ openAtLogin: false });
  }

  /** Check OS-level state (not cache) */
  async isEnabled(): Promise<boolean> {
    if (!this.isPackaged || process.platform === 'linux') {
      return false;
    }

    try {
      return app.getLoginItemSettings().openAtLogin ?? false;
    } catch {
      throw new Error('PLATFORM_ERROR');
    }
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
