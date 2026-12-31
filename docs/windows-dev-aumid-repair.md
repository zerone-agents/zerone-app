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

> **Note:** The TypeScript unit test (`src/__tests__/unit/windows-app-user-model-id.test.ts`) verifies `isConflictingDevShortcut` matching semantics only; it does **not** execute the PowerShell script below. Always run the preview first on Windows.

Replace `$RepoRoot` with the absolute path to your `zerone-app` checkout. This script **only** matches Start Menu `.lnk` files whose:
- target path equals `<RepoRoot>\node_modules\electron\dist\electron.exe` (case-insensitive, normalized), **and**
- `System.AppUserModel.ID` equals `com.zerone.app` (case-insensitive).

It leaves the packaged `Zerone.lnk` and any other project's Electron shortcuts untouched. Each shortcut is read inside `try/catch`, and deletion **re-reads and re-verifies** both properties immediately before calling `Remove-Item -LiteralPath` rather than trusting a saved preview list.

```powershell
$RepoRoot = 'C:\path\to\zerone-app'
$DevExe = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe')).TrimEnd('\').ToLowerInvariant()
$PackagedAppId = 'com.zerone.app'
$StartMenuDirs = @(
  [Environment]::GetFolderPath('Programs'),
  [Environment]::GetFolderPath('CommonPrograms')
) | Where-Object { $_ -and (Test-Path $_) }

$Shell = New-Object -ComObject Shell.Application
function Get-ShortcutProps {
  param([Parameter(Mandatory)][string]$Path)
  try {
    $Item = $Shell.Namespace((Split-Path -Parent $Path)).ParseName((Split-Path -Leaf $Path))
    if (-not $Item) { return $null }
    $RawTarget = [string]$Item.ExtendedProperty('System.Link.TargetParsingPath')
    $RawAppId = [string]$Item.ExtendedProperty('System.AppUserModel.ID')
    if (-not $RawTarget -or -not $RawAppId) { return $null }
    [PSCustomObject]@{
      Shortcut         = $Path
      Target           = $RawTarget
      NormalizedTarget = ([System.IO.Path]::GetFullPath($RawTarget)).TrimEnd('\').ToLowerInvariant()
      AppId            = $RawAppId.Trim()
    }
  } catch {
    # Skip shortcuts that cannot be read or whose target path cannot be normalized.
    return $null
  }
}

$Candidates = foreach ($Dir in $StartMenuDirs) {
  Get-ChildItem -Path $Dir -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $Props = Get-ShortcutProps -Path $_.FullName
    if ($Props -and $Props.NormalizedTarget -eq $DevExe -and $Props.AppId.ToLowerInvariant() -eq $PackagedAppId) {
      $Props
    }
  }
}

# Preview matches first:
$Candidates | Select-Object Shortcut, Target, AppId | Format-Table -AutoSize

# After verifying the preview only contains this repo's legacy dev shortcut,
# uncomment the block below to re-verify each shortcut right before removal.
# Replace -WhatIf with nothing only after confirming the dry-run output.
# foreach ($Candidate in $Candidates) {
#   if (-not (Test-Path -LiteralPath $Candidate.Shortcut)) { continue }
#   $Fresh = Get-ShortcutProps -Path $Candidate.Shortcut
#   if ($Fresh -and $Fresh.NormalizedTarget -eq $DevExe -and $Fresh.AppId.ToLowerInvariant() -eq $PackagedAppId) {
#     Remove-Item -LiteralPath $Candidate.Shortcut -WhatIf
#   }
# }
```

After removing the conflicting shortcut (and unpinning/re-pinning the taskbar icon if it was pinned while conflicting), re-run the read-only check in section 1 and confirm `com.zerone.app` resolves solely to the installed `Zerone.exe`.
