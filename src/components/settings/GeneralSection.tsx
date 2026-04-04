"use client";

import { useState, useCallback, useEffect } from "react";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useTranslation } from "@/hooks/useTranslation";
import { useAccountInfo } from "@/hooks/useAccountInfo";
import { useUpdater } from "@/hooks/useUpdater";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n";
import type { TranslationKey } from "@/i18n";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { FieldRow } from "@/components/patterns/FieldRow";
import { StatusBanner } from "@/components/patterns/StatusBanner";
import { AppearanceSection } from "./AppearanceSection";

function formatRelativeTime(timestamp: number | null): string {
  if (!timestamp) return '';
  
  const now = Date.now();
  const diff = now - timestamp;
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  
  if (seconds < 60) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  
  return new Date(timestamp).toLocaleDateString();
}

export function GeneralSection() {
  const [skipPermissions, setSkipPermissions] = useState(false);
  const [showSkipPermWarning, setShowSkipPermWarning] = useState(false);
  const [skipPermSaving, setSkipPermSaving] = useState(false);
  const [generativeUI, setGenerativeUI] = useState(true);
  const [generativeUISaving, setGenerativeUISaving] = useState(false);
  const [closeBehavior, setCloseBehavior] = useState<'quit' | 'minimize-to-tray'>('quit');
  const [isElectron, setIsElectron] = useState(false);
  const [shortcutInfo, setShortcutInfo] = useState<{ accelerator: string; isRegistered: boolean } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const { accountInfo } = useAccountInfo();
  const { t, locale, setLocale } = useTranslation();
  const updater = useUpdater();
  const isUpdaterAvailable = typeof window !== 'undefined' && !!window.electronAPI?.updater;

  useEffect(() => {
    if (typeof window !== 'undefined' && window.electronAPI?.window) {
      setIsElectron(true);
      window.electronAPI.window.getCloseBehavior().then((behavior) => {
        setCloseBehavior(behavior);
      });
      window.electronAPI.shortcut?.get().then((info) => {
        setShortcutInfo(info);
      });
    }
  }, []);

  const fetchAppSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/app");
      if (res.ok) {
        const data = await res.json();
        const appSettings = data.settings || {};
        setSkipPermissions(appSettings.dangerously_skip_permissions === "true");
        // generative_ui_enabled defaults to true when not set
        setGenerativeUI(appSettings.generative_ui_enabled !== "false");
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchAppSettings();
  }, [fetchAppSettings]);

  const handleSkipPermToggle = (checked: boolean) => {
    if (checked) {
      setShowSkipPermWarning(true);
    } else {
      saveSkipPermissions(false);
    }
  };

  const saveSkipPermissions = async (enabled: boolean) => {
    setSkipPermSaving(true);
    try {
      const res = await fetch("/api/settings/app", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: { dangerously_skip_permissions: enabled ? "true" : "" },
        }),
      });
      if (res.ok) {
        setSkipPermissions(enabled);
      }
    } catch {
      // ignore
    } finally {
      setSkipPermSaving(false);
      setShowSkipPermWarning(false);
    }
  };

  const handleGenerativeUIToggle = async (checked: boolean) => {
    setGenerativeUISaving(true);
    try {
      const res = await fetch("/api/settings/app", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: { generative_ui_enabled: checked ? "" : "false" },
        }),
      });
      if (res.ok) {
        setGenerativeUI(checked);
      }
    } catch {
      // ignore
    } finally {
      setGenerativeUISaving(false);
    }
  };

  const handleCloseBehaviorChange = async (value: string) => {
    const behavior = value as 'quit' | 'minimize-to-tray';
    setCloseBehavior(behavior);
    await window.electronAPI?.window?.setCloseBehavior(behavior);
  };

  const formatAccelerator = (accel: string): string => {
    const isMac = typeof window !== 'undefined' && window.electronAPI?.versions?.platform === 'darwin';
    return accel
      .replace('Control', isMac ? '\u2303' : 'Ctrl')
      .replace('CommandOrControl', isMac ? '\u2318' : 'Ctrl')
      .replace('Alt', isMac ? '\u2325' : 'Alt')
      .replace('Shift', isMac ? '\u21E7' : 'Shift')
      .replace('+', ' + ');
  };

  const cancelRecording = useCallback(() => {
    setIsRecording(false);
    setShortcutError(null);
  }, []);

  const startRecording = () => {
    setIsRecording(true);
    setShortcutError(null);
  };

  useEffect(() => {
    if (!isRecording) return;

    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cancelRecording();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;

      const parts: string[] = [];
      if (e.ctrlKey) parts.push('Control');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      if (e.metaKey) parts.push('Super');

      const codeToKey: Record<string, string> = {
        Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
        Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
        Space: 'Space',
      };
      let key: string;
      if (e.code.startsWith('Key')) {
        key = e.code.slice(3);
      } else if (e.code.startsWith('Digit')) {
        key = e.code.slice(5);
      } else if (codeToKey[e.code]) {
        key = codeToKey[e.code];
      } else {
        key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      }
      parts.push(key);

      if (parts.length < 2) return;

      const accelerator = parts.join('+');
      const result = await window.electronAPI?.shortcut?.set(accelerator);
      if (result?.success) {
        setShortcutInfo({ accelerator, isRegistered: true });
        setIsRecording(false);
        setShortcutError(null);
      } else {
        setShortcutError('conflict');
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isRecording, cancelRecording]);

  const handleResetShortcut = async () => {
    const result = await window.electronAPI?.shortcut?.reset();
    if (result?.success) {
      setShortcutInfo({ accelerator: result.accelerator, isRegistered: true });
      setShortcutError(null);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      {/* General settings card */}
      <SettingsCard className={skipPermissions ? "border-status-warning-border bg-status-warning-muted" : undefined}>
        {/* Auto-approve toggle */}
        <FieldRow
          label={t('settings.autoApproveTitle')}
          description={t('settings.autoApproveDesc')}
        >
          <Switch
            checked={skipPermissions}
            onCheckedChange={handleSkipPermToggle}
            disabled={skipPermSaving}
          />
        </FieldRow>
        {skipPermissions && (
          <StatusBanner variant="warning">
            <span className="h-2 w-2 shrink-0 rounded-full bg-status-warning inline-block mr-1" />
            {t('settings.autoApproveWarning')}
          </StatusBanner>
        )}

        {/* Generative UI toggle */}
        <FieldRow
          label={t('settings.generativeUITitle')}
          description={t('settings.generativeUIDesc')}
          separator
        >
          <Switch
            checked={generativeUI}
            onCheckedChange={handleGenerativeUIToggle}
            disabled={generativeUISaving}
          />
        </FieldRow>

        {/* Language picker */}
        <FieldRow
          label={t('settings.language')}
          description={t('settings.languageDesc')}
          separator
        >
          <Select value={locale} onValueChange={(v) => setLocale(v as Locale)}>
            <SelectTrigger className="w-[140px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_LOCALES.map((l) => (
                <SelectItem key={l.value} value={l.value}>{l.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldRow>

        {/* Close behavior picker */}
        {isElectron && (
          <>
          <FieldRow
            label={t('settings.closeBehavior')}
            description={t('settings.closeBehaviorDesc')}
            separator
          >
            <Select value={closeBehavior} onValueChange={handleCloseBehaviorChange}>
              <SelectTrigger className="w-[200px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="quit">{t('settings.closeQuit')}</SelectItem>
                <SelectItem value="minimize-to-tray">{t('settings.closeMinimizeToTray')}</SelectItem>
              </SelectContent>
            </Select>
          </FieldRow>
          <FieldRow
            label={t('settings.globalShortcut')}
            description={t('settings.globalShortcutDesc')}
            separator
          >
            <div className="flex items-center gap-2">
              {isRecording ? (
                <span className="text-xs text-muted-foreground animate-pulse">
                  {t('settings.globalShortcutRecording')}
                </span>
              ) : (
                <kbd className="inline-flex items-center rounded border border-border bg-muted px-2 py-0.5 text-xs font-mono">
                  {shortcutInfo ? formatAccelerator(shortcutInfo.accelerator) : '...'}
                </kbd>
              )}
              {isRecording ? (
                <Button variant="ghost" size="sm" onClick={cancelRecording}>
                  {t('settings.cancel')}
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={startRecording}>
                  {t('settings.globalShortcutRecord')}
                </Button>
              )}
              {!isRecording && (
                <Button variant="ghost" size="sm" onClick={handleResetShortcut}>
                  {t('settings.globalShortcutReset')}
                </Button>
              )}
            </div>
          </FieldRow>
          {shortcutError === 'conflict' && (
            <StatusBanner variant="error">
              {t('settings.globalShortcutConflict')}
            </StatusBanner>
          )}
          </>
        )}

        {/* Update check */}
        {isElectron && isUpdaterAvailable && (
          <>
            <FieldRow
              label={t('settings.softwareUpdate')}
              description={t('settings.softwareUpdateDescription')}
              separator
            >
              <Button 
                variant="outline" 
                size="sm" 
                onClick={updater.checkForUpdates}
                disabled={updater.status === 'checking'}
              >
                {updater.status === 'checking' 
                  ? t('settings.checking')
                  : t('settings.checkForUpdates')
                }
              </Button>
            </FieldRow>
            
            {/* Download progress */}
            {updater.status === 'downloading' && (
              <StatusBanner variant="info">
                {t('update.downloading')}
              </StatusBanner>
            )}
            
            {/* Update available - show install button */}
            {updater.status === 'available' && (
              <StatusBanner variant="info">
                <div className="flex items-center justify-between w-full">
                  <span>
                    {t('settings.updateAvailable' as TranslationKey, { version: updater.info?.version || '...' })}
                  </span>
                  <Button variant="outline" size="sm" onClick={updater.downloadUpdate}>
                    {t('update.installUpdate')}
                  </Button>
                </div>
              </StatusBanner>
            )}
            
            {/* Update downloaded - show restart button */}
            {updater.status === 'downloaded' && (
              <StatusBanner variant="success">
                <div className="flex items-center justify-between w-full">
                  <span>
                    {t('update.readyToInstall' as TranslationKey, { version: updater.info?.version || '...' })}
                  </span>
                  <Button variant="default" size="sm" onClick={updater.quitAndInstall}>
                    {t('update.restartNow')}
                  </Button>
                </div>
              </StatusBanner>
            )}
            
            {/* Already on latest version */}
            {updater.status === 'not-available' && (
              <StatusBanner variant="success">
                {t('settings.latestVersion')}
              </StatusBanner>
            )}
            
            {/* Throttled - please wait */}
            {updater.status === 'error' && updater.error?.includes('wait') && (
              <StatusBanner variant="warning">
                {updater.error}
              </StatusBanner>
            )}
            
            {/* Other errors */}
            {updater.status === 'error' && !updater.error?.includes('wait') && (
              <StatusBanner variant="error">
                {updater.error}
              </StatusBanner>
            )}
          </>
        )}

      </SettingsCard>

      {/* Appearance */}
      <AppearanceSection />

      {/* Account info */}
      {accountInfo && (
        <SettingsCard title={t('settings.accountInfo' as TranslationKey)}>
          <div className="space-y-1">
            {accountInfo.email && (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{t('settings.email' as TranslationKey)}:</span> {accountInfo.email}
              </p>
            )}
            {accountInfo.organization && (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{t('settings.organization' as TranslationKey)}:</span> {accountInfo.organization}
              </p>
            )}
            {accountInfo.subscriptionType && (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{t('settings.subscription' as TranslationKey)}:</span> {accountInfo.subscriptionType}
              </p>
            )}
          </div>
        </SettingsCard>
      )}

      {/* Skip-permissions warning dialog */}
      <AlertDialog open={showSkipPermWarning} onOpenChange={setShowSkipPermWarning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.autoApproveDialogTitle')}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  {t('settings.autoApproveDialogDesc')}
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>{t('settings.autoApproveShellCommands')}</li>
                  <li>{t('settings.autoApproveFileOps')}</li>
                  <li>{t('settings.autoApproveNetwork')}</li>
                </ul>
                <p className="font-medium text-status-warning-foreground">
                  {t('settings.autoApproveTrustWarning')}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => saveSkipPermissions(true)}
              className="bg-status-warning hover:bg-status-warning/80 text-white"
            >
              {t('settings.enableAutoApprove')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
