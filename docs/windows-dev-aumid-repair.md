# Windows Dev AppUserModelID Conflict Repair (Issue #322)

## Background

Prior to the fix for issue #322, `electron/main.ts` unconditionally called:

```ts
app.setAppUserModelId('com.zerone.app');
```

on Windows for both packaged and unpackaged (`electron:dev`) runs. When both were used on the same machine, Windows could hold a legacy Start Menu shortcut (e.g. `Electron.lnk`) pointing to `<repo>\node_modules\electron\dist\electron.exe` with `System.AppUserModel.ID = com.zerone.app`, causing `shell:AppsFolder\com.zerone.app` and the taskbar icon to resolve to Electron instead of Zerone.

Current behavior:
- **Packaged Windows app** (`app.isPackaged === true`): `com.zerone.app` (matches `electron-builder.yml`).
- **Unpackaged / dev Windows app** (`app.isPackaged === false`): `com.zerone.app.dev`.

`build/installer.nsh` intentionally does **not** remove `Electron.lnk`, because the installer cannot know where a developer cloned this repository and must never delete another project's Electron shortcut.

## 1. Read-only Inspection

Run in PowerShell to see what Windows Shell currently resolves for `com.zerone.app`:

```powershell
Get-StartApps | Where-Object AppID -eq 'com.zerone.app'
$item = (New-Object -ComObject Shell.Application).Namespace('shell:AppsFolder').Items() |
  Where-Object Path -eq 'com.zerone.app'
$item | ForEach-Object { [PSCustomObject]@{ Name = $_.Name; Target = $_.ExtendedProperty('System.Link.TargetParsingPath') } }
```

## 2. Targeted Cleanup of This Repo's Legacy Dev Shortcut

Replace `$RepoRoot` with the absolute path to your `zerone-app` checkout. This script **only** matches Start Menu `.lnk` files whose:
- target path equals `<RepoRoot>\node_modules\electron\dist\electron.exe`, **and**
- `System.AppUserModel.ID` equals `com.zerone.app`.

It leaves the packaged `Zerone.lnk` and any other project's Electron shortcuts untouched.

```powershell
$RepoRoot = 'C:\path\to\zerone-app'
$DevExe = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe'))
$StartMenuDirs = @(
  [Environment]::GetFolderPath('Programs'),
  [Environment]::GetFolderPath('CommonPrograms')
) | Where-Object { $_ -and (Test-Path $_) }

$Shell = New-Object -ComObject Shell.Application
$Matches = foreach ($Dir in $StartMenuDirs) {
  Get-ChildItem -Path $Dir -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $Folder = $Shell.Namespace($_.DirectoryName)
    $Item = $Folder.ParseName($_.Name)
    $Target = [string]$Item.ExtendedProperty('System.Link.TargetParsingPath')
    $AppId = [string]$Item.ExtendedProperty('System.AppUserModel.ID')
    if ($Target -and $AppId -eq 'com.zerone.app' -and
        ([System.IO.Path]::GetFullPath($Target)).TrimEnd('\').ToLowerInvariant() -eq $DevExe.TrimEnd('\').ToLowerInvariant()) {
      [PSCustomObject]@{ Shortcut = $_.FullName; Target = $Target; AppId = $AppId }
    }
  }
}

# Preview matches first:
$Matches | Format-Table -AutoSize

# After verifying the list only contains this repo's legacy dev shortcut, remove it:
# $Matches | ForEach-Object { Remove-Item -LiteralPath $_.Shortcut -WhatIf }
# $Matches | ForEach-Object { Remove-Item -LiteralPath $_.Shortcut }
```

After removing the conflicting shortcut (and unpinning/re-pinning the taskbar icon if it was pinned while conflicting), re-run the read-only check in section 1 and confirm `com.zerone.app` resolves solely to the installed `Zerone.exe`.
