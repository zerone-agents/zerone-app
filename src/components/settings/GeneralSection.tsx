"use client";

import { useState, useCallback, useEffect } from "react";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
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
import { SUPPORTED_LOCALES, type Locale } from "@/i18n";
import type { TranslationKey } from "@/i18n";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { FieldRow } from "@/components/patterns/FieldRow";
import { StatusBanner } from "@/components/patterns/StatusBanner";
import { AppearanceSection } from "./AppearanceSection";
import { AutoStartToggle } from "./AutoStartToggle";
import { AppActivityKeepaliveToggle } from "./AppActivityKeepaliveToggle";

export function GeneralSection({ highlightAppActivityKeepalive = false }: { highlightAppActivityKeepalive?: boolean }) {
  const [skipPermissions, setSkipPermissions] = useState(false);
  const [showSkipPermWarning, setShowSkipPermWarning] = useState(false);
  const [skipPermSaving, setSkipPermSaving] = useState(false);
  const [isElectron, setIsElectron] = useState(false);
  const [shortcutInfo, setShortcutInfo] = useState<{ accelerator: string; isRegistered: boolean } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [collapseSessionList, setCollapseSessionList] = useState(false);
  const [hardwareAcceleration, setHardwareAcceleration] = useState(false);
  const [hardwareAccelerationRestartRequired, setHardwareAccelerationRestartRequired] = useState(false);
  const [hardwareAccelerationAvailable, setHardwareAccelerationAvailable] = useState(false);
  const [restartSupported, setRestartSupported] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const { accountInfo } = useAccountInfo();
  const { t, locale, setLocale } = useTranslation();

  useEffect(() => {
    if (typeof window !== 'undefined' && window.electronAPI?.window) {
      setIsElectron(true);
      window.electronAPI.shortcut?.get().then((info) => {
        setShortcutInfo(info);
      });
      const hardwareAccelerationApi = window.electronAPI.hardwareAcceleration;
      if (!hardwareAccelerationApi) return;
      hardwareAccelerationApi.get()
        .then(({ enabled, activeEnabled, restartSupported: canRestart }) => {
          setHardwareAcceleration(enabled);
          setHardwareAccelerationRestartRequired(enabled !== activeEnabled);
          setRestartSupported(canRestart);
          setHardwareAccelerationAvailable(true);
        })
        .catch(() => setHardwareAccelerationAvailable(false));
    }
  }, []);

  const fetchAppSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/app");
      if (res.ok) {
        const data = await res.json();
        const appSettings = data.settings || {};
        setSkipPermissions(appSettings.dangerously_skip_permissions === "true");
        setCollapseSessionList(appSettings.collapse_session_list === "true");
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

  const handleCollapseSessionListToggle = async (checked: boolean) => {
    try {
      const res = await fetch("/api/settings/app", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: { collapse_session_list: checked ? "true" : "" },
        }),
      });
      if (res.ok) {
        setCollapseSessionList(checked);
        window.dispatchEvent(new CustomEvent('app-settings-changed'));
      }
    } catch {
      // ignore
    }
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

  const handleHardwareAccelerationToggle = async (enabled: boolean) => {
    try {
      const result = await window.electronAPI?.hardwareAcceleration?.set(enabled);
      if (result?.success) {
        setHardwareAcceleration(enabled);
        setHardwareAccelerationRestartRequired(result.restartRequired);
      }
    } catch {
      setHardwareAccelerationAvailable(false);
    }
  };

  const handleRestart = async () => {
    setRestarting(true);
    try {
      await window.electronAPI?.app?.restart();
    } catch {
      setRestarting(false);
    }
  };

  return (
    <div className="space-y-6">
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

        {/* Collapse session list toggle */}
        <FieldRow
          label={t('settings.collapseSessionList')}
          description={t('settings.collapseSessionListDesc')}
          separator
        >
          <Switch
            checked={collapseSessionList}
            onCheckedChange={handleCollapseSessionListToggle}
          />
        </FieldRow>

        {/* Close behavior picker */}
        {isElectron && (
          <>
          <AutoStartToggle />
          <AppActivityKeepaliveToggle highlight={highlightAppActivityKeepalive} />
          <FieldRow
            label={t('settings.hardwareAcceleration')}
            description={t('settings.hardwareAccelerationDesc')}
            separator
          >
            <Switch
              checked={hardwareAcceleration}
              onCheckedChange={handleHardwareAccelerationToggle}
              disabled={!hardwareAccelerationAvailable}
            />
          </FieldRow>
          {!hardwareAccelerationAvailable && (
            <StatusBanner variant="warning">
              {t('settings.hardwareAccelerationUnavailable')}
            </StatusBanner>
          )}
          {hardwareAccelerationRestartRequired && (
            <StatusBanner variant="warning">
              <div className="flex items-center justify-between gap-3">
                <span>{t('settings.hardwareAccelerationRestartRequired')}</span>
                <Button size="sm" variant="outline" onClick={handleRestart} disabled={restarting || !restartSupported}>
                  {restarting ? t('settings.restarting') : t('settings.restartNow')}
                </Button>
              </div>
            </StatusBanner>
          )}
          {hardwareAccelerationRestartRequired && !restartSupported && (
            <StatusBanner variant="info">
              {t('settings.hardwareAccelerationRestartDevMode')}
            </StatusBanner>
          )}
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
