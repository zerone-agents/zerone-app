"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldRow } from "@/components/patterns/FieldRow";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { StatusBanner } from "@/components/patterns/StatusBanner";
import { useTranslation } from "@/hooks/useTranslation";
import { useClientPlatform } from "@/hooks/useClientPlatform";
import type { TranslationKey } from "@/i18n";

interface ReadonlyShortcut {
  label: TranslationKey;
  description: TranslationKey;
  mac: string;
  other: string;
}

const readonlyShortcuts: ReadonlyShortcut[] = [
  { label: 'settings.shortcutGlobalSearch', description: 'settings.shortcutGlobalSearchDesc', mac: '⌘ K', other: 'Ctrl + K' },
  { label: 'settings.shortcutNewChat', description: 'settings.shortcutNewChatDesc', mac: '⌘ N', other: 'Ctrl + N' },
  { label: 'settings.shortcutToggleSidebar', description: 'settings.shortcutToggleSidebarDesc', mac: '⌘ B', other: 'Ctrl + B' },
  { label: 'settings.shortcutToggleFileTree', description: 'settings.shortcutToggleFileTreeDesc', mac: '⌘ T', other: 'Ctrl + T' },
  { label: 'settings.shortcutRenameSession', description: 'settings.shortcutRenameSessionDesc', mac: '⌘ E', other: 'Ctrl + E' },
  { label: 'settings.shortcutWorkspaceMemory', description: 'settings.shortcutWorkspaceMemoryDesc', mac: '⌘ M', other: 'Ctrl + M' },
  { label: 'settings.shortcutCurrentSearch', description: 'settings.shortcutCurrentSearchDesc', mac: '⌘ F', other: 'Ctrl + F' },
  { label: 'settings.shortcutSendMessage', description: 'settings.shortcutSendMessageDesc', mac: 'Enter', other: 'Enter' },
  { label: 'settings.shortcutNewLine', description: 'settings.shortcutNewLineDesc', mac: '⇧ Enter', other: 'Shift + Enter' },
];

function ShortcutKey({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-16 items-center justify-center rounded border border-border bg-muted px-2 py-1 text-xs font-mono">
      {children}
    </kbd>
  );
}

export function ShortcutsSection() {
  const { t } = useTranslation();
  const { isMac } = useClientPlatform();
  const [isElectron, setIsElectron] = useState(false);
  const [shortcutInfo, setShortcutInfo] = useState<{ accelerator: string; isRegistered: boolean } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [shortcutError, setShortcutError] = useState<string | null>(null);

  useEffect(() => {
    const shortcutApi = window.electronAPI?.shortcut;
    if (!shortcutApi) return;
    shortcutApi.get().then((info) => {
      setIsElectron(true);
      setShortcutInfo(info);
    });
  }, []);

  const formatAccelerator = (accelerator: string): string => accelerator
    .replace('CommandOrControl', isMac ? '⌘' : 'Ctrl')
    .replace('Control', isMac ? '⌃' : 'Ctrl')
    .replace('Super', isMac ? '⌘' : 'Super')
    .replace('Alt', isMac ? '⌥' : 'Alt')
    .replace('Shift', isMac ? '⇧' : 'Shift')
    .replaceAll('+', ' + ');

  const cancelRecording = useCallback(() => {
    setIsRecording(false);
    setShortcutError(null);
  }, []);

  useEffect(() => {
    if (!isRecording) return;

    const handleKeyDown = async (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancelRecording();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;

      const parts: string[] = [];
      if (event.ctrlKey) parts.push('Control');
      if (event.altKey) parts.push('Alt');
      if (event.shiftKey) parts.push('Shift');
      if (event.metaKey) parts.push('Super');

      const codeToKey: Record<string, string> = {
        Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
        Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
        Space: 'Space',
      };
      const key = event.code.startsWith('Key')
        ? event.code.slice(3)
        : event.code.startsWith('Digit')
          ? event.code.slice(5)
          : codeToKey[event.code] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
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
    <div className="space-y-6">
      <SettingsCard title={t('settings.shortcuts')} description={t('settings.shortcutsDesc')}>
        {isElectron && (
          <>
            <FieldRow label={t('settings.globalShortcut')} description={t('settings.globalShortcutDesc')}>
              <div className="flex items-center gap-2">
                {isRecording ? (
                  <span className="text-xs text-muted-foreground animate-pulse">
                    {t('settings.globalShortcutRecording')}
                  </span>
                ) : (
                  <ShortcutKey>{shortcutInfo ? formatAccelerator(shortcutInfo.accelerator) : '...'}</ShortcutKey>
                )}
                <Button variant={isRecording ? 'ghost' : 'outline'} size="sm" onClick={isRecording ? cancelRecording : () => {
                  setIsRecording(true);
                  setShortcutError(null);
                }}>
                  {isRecording ? t('settings.cancel') : t('settings.globalShortcutRecord')}
                </Button>
                {!isRecording && (
                  <Button variant="ghost" size="sm" onClick={handleResetShortcut}>
                    {t('settings.globalShortcutReset')}
                  </Button>
                )}
              </div>
            </FieldRow>
            {shortcutError === 'conflict' && (
              <StatusBanner variant="error">{t('settings.globalShortcutConflict')}</StatusBanner>
            )}
          </>
        )}

        {readonlyShortcuts.map((shortcut, index) => (
          <FieldRow
            key={shortcut.label}
            label={t(shortcut.label)}
            description={t(shortcut.description)}
            separator={index > 0 || isElectron}
          >
            <ShortcutKey>{isMac ? shortcut.mac : shortcut.other}</ShortcutKey>
          </FieldRow>
        ))}
      </SettingsCard>
    </div>
  );
}
