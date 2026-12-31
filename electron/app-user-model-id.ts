export const PACKAGED_WINDOWS_APP_ID = 'com.zerone.app';
export const DEV_WINDOWS_APP_ID = 'com.zerone.app.dev';

export interface WindowsAppUserModelIdOptions {
  platform: NodeJS.Platform;
  isPackaged: boolean;
}

export interface StartMenuShortcutInfo {
  shortcutPath: string;
  targetPath: string;
  appUserModelId: string;
}

export function resolveWindowsAppUserModelId(
  options: WindowsAppUserModelIdOptions,
): string | null {
  if (options.platform !== 'win32') {
    return null;
  }
  return options.isPackaged ? PACKAGED_WINDOWS_APP_ID : DEV_WINDOWS_APP_ID;
}

function normalizeWindowsPath(value: string): string {
  return value.trim().replace(/\//g, '\\').replace(/\\+$/g, '').toLowerCase();
}

export function isConflictingDevShortcut(
  shortcut: StartMenuShortcutInfo,
  devExecutablePath: string,
  packagedAppId: string = PACKAGED_WINDOWS_APP_ID,
): boolean {
  const normalizedTarget = normalizeWindowsPath(shortcut.targetPath);
  const normalizedDevExe = normalizeWindowsPath(devExecutablePath);
  const normalizedShortcutAppId = shortcut.appUserModelId.trim().toLowerCase();
  const normalizedPackagedAppId = packagedAppId.trim().toLowerCase();

  if (!normalizedTarget || !normalizedDevExe || !normalizedShortcutAppId || !normalizedPackagedAppId) {
    return false;
  }

  return (
    normalizedTarget === normalizedDevExe
    && normalizedShortcutAppId === normalizedPackagedAppId
  );
}
