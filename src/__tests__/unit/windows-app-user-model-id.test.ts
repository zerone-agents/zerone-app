import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEV_WINDOWS_APP_ID,
  PACKAGED_WINDOWS_APP_ID,
  isConflictingDevShortcut,
  resolveWindowsAppUserModelId,
} from '../../../electron/app-user-model-id';

const REPO_ROOT = path.resolve(__dirname, '../../..');

test('uses com.zerone.app exclusively for packaged Windows builds', () => {
  assert.equal(
    resolveWindowsAppUserModelId({ platform: 'win32', isPackaged: true }),
    PACKAGED_WINDOWS_APP_ID,
  );
  assert.equal(PACKAGED_WINDOWS_APP_ID, 'com.zerone.app');
});

test('uses a distinct AppUserModelID for unpackaged Windows dev builds', () => {
  const devId = resolveWindowsAppUserModelId({ platform: 'win32', isPackaged: false });
  assert.equal(devId, DEV_WINDOWS_APP_ID);
  assert.notEqual(devId, PACKAGED_WINDOWS_APP_ID);
});

test('returns null on non-Windows platforms', () => {
  assert.equal(resolveWindowsAppUserModelId({ platform: 'darwin', isPackaged: true }), null);
  assert.equal(resolveWindowsAppUserModelId({ platform: 'darwin', isPackaged: false }), null);
  assert.equal(resolveWindowsAppUserModelId({ platform: 'linux', isPackaged: true }), null);
  assert.equal(resolveWindowsAppUserModelId({ platform: 'linux', isPackaged: false }), null);
});

test('matches only this repo dev electron.exe shortcut carrying the packaged AppUserModelID', () => {
  const devExe = 'C:\\work\\zerone-app\\node_modules\\electron\\dist\\electron.exe';

  assert.equal(
    isConflictingDevShortcut(
      {
        shortcutPath: 'C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Electron.lnk',
        targetPath: 'c:/work/zerone-app/node_modules/electron/dist/electron.exe',
        appUserModelId: 'COM.ZERONE.APP',
      },
      devExe,
    ),
    true,
  );

  // Other project's Electron shortcut must never match.
  assert.equal(
    isConflictingDevShortcut(
      {
        shortcutPath: 'C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Electron.lnk',
        targetPath: 'C:\\work\\other-app\\node_modules\\electron\\dist\\electron.exe',
        appUserModelId: PACKAGED_WINDOWS_APP_ID,
      },
      devExe,
    ),
    false,
  );

  // Packaged Zerone.exe shortcut must never match.
  assert.equal(
    isConflictingDevShortcut(
      {
        shortcutPath: 'C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Zerone.lnk',
        targetPath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Zerone\\Zerone.exe',
        appUserModelId: PACKAGED_WINDOWS_APP_ID,
      },
      devExe,
    ),
    false,
  );

  // Dev shortcut already migrated to the dev AUMID must not match.
  assert.equal(
    isConflictingDevShortcut(
      {
        shortcutPath: 'C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Electron.lnk',
        targetPath: devExe,
        appUserModelId: DEV_WINDOWS_APP_ID,
      },
      devExe,
    ),
    false,
  );

  // Empty fields and prefix-spoofed paths must not match.
  assert.equal(
    isConflictingDevShortcut(
      {
        shortcutPath: 'C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Electron.lnk',
        targetPath: '',
        appUserModelId: PACKAGED_WINDOWS_APP_ID,
      },
      devExe,
    ),
    false,
  );
  assert.equal(
    isConflictingDevShortcut(
      {
        shortcutPath: 'C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Electron.lnk',
        targetPath: `${devExe}.bak`,
        appUserModelId: PACKAGED_WINDOWS_APP_ID,
      },
      devExe,
    ),
    false,
  );
});

test('keeps electron-builder.yml appId aligned with packaged AppUserModelID and main.ts free of hardcoded call', () => {
  const builderConfig = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf-8');
  assert.match(builderConfig, new RegExp(`^appId:\\s*${PACKAGED_WINDOWS_APP_ID.replace(/\./g, '\\.')}\\s*$`, 'm'));

  const mainSource = fs.readFileSync(path.join(REPO_ROOT, 'electron/main.ts'), 'utf-8');
  assert.doesNotMatch(mainSource, /setAppUserModelId\(\s*['"]com\.zerone\.app['"]\s*\)/);
  assert.match(mainSource, /resolveWindowsAppUserModelId\(/);
});
