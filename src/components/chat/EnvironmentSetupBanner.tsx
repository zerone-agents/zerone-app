'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Code, File, GitBranch, Terminal, Warning } from '@/components/ui/icon';
import type { TranslationKey } from '@/i18n';
import { CDN } from '@/lib/cdn';
import { useTranslation } from '@/hooks/useTranslation';

type Platform = 'macos' | 'windows';

interface SetupItem {
  id: 'homebrew' | 'git' | 'node' | 'python' | 'officecli';
  tone: 'warning' | 'info';
  labelKey: TranslationKey;
  detailKey: TranslationKey;
  installPromptKey: TranslationKey;
  windowsInstallPromptKey?: TranslationKey;
}

interface EnvironmentSetupBannerProps {
  onInstall: (prompt: string) => void;
  onVisibilityChange?: (visible: boolean) => void;
}

interface EnvironmentSetupStatus {
  platform: Platform | null;
  tools: Record<SetupItem['id'], boolean>;
}

const MACOS_ITEMS: SetupItem[] = [
  { id: 'homebrew', tone: 'warning', labelKey: 'chat.setup.homebrew', detailKey: 'chat.setup.homebrew.required', installPromptKey: 'chat.setup.homebrew.installPrompt' },
  { id: 'git', tone: 'warning', labelKey: 'chat.setup.git', detailKey: 'chat.setup.git.required', installPromptKey: 'chat.setup.git.installPrompt', windowsInstallPromptKey: 'chat.setup.git.windowsInstallPrompt' },
  { id: 'node', tone: 'info', labelKey: 'chat.setup.node', detailKey: 'chat.setup.node.recommended', installPromptKey: 'chat.setup.node.installPrompt' },
  { id: 'python', tone: 'info', labelKey: 'chat.setup.python', detailKey: 'chat.setup.python.recommended', installPromptKey: 'chat.setup.python.installPrompt' },
  { id: 'officecli', tone: 'info', labelKey: 'chat.setup.officecli', detailKey: 'chat.setup.officecli.recommended', installPromptKey: 'chat.setup.officecli.installPrompt', windowsInstallPromptKey: 'chat.setup.officecli.windowsInstallPrompt' },
];

const WINDOWS_ITEMS: SetupItem[] = [
  { id: 'git', tone: 'warning', labelKey: 'chat.setup.git', detailKey: 'chat.setup.git.required', installPromptKey: 'chat.setup.git.installPrompt', windowsInstallPromptKey: 'chat.setup.git.windowsInstallPrompt' },
  { id: 'node', tone: 'info', labelKey: 'chat.setup.node', detailKey: 'chat.setup.node.recommended', installPromptKey: 'chat.setup.node.installPrompt' },
  { id: 'python', tone: 'info', labelKey: 'chat.setup.python', detailKey: 'chat.setup.python.recommended', installPromptKey: 'chat.setup.python.installPrompt' },
  { id: 'officecli', tone: 'info', labelKey: 'chat.setup.officecli', detailKey: 'chat.setup.officecli.recommended', installPromptKey: 'chat.setup.officecli.installPrompt', windowsInstallPromptKey: 'chat.setup.officecli.windowsInstallPrompt' },
];

const ITEM_ICONS = {
  homebrew: Terminal,
  git: GitBranch,
  node: Terminal,
  python: Code,
  officecli: File,
};

/** Shows suggested agent capabilities; installation is delegated to the chat agent. */
export function EnvironmentSetupBanner({ onInstall, onVisibilityChange }: EnvironmentSetupBannerProps) {
  const { t } = useTranslation();
  const [setupStatus, setSetupStatus] = useState<EnvironmentSetupStatus | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/environment/setup-status', { signal: controller.signal })
      .then((res) => res.ok ? res.json() : null)
      .then((data: EnvironmentSetupStatus | null) => setSetupStatus(data))
      .catch(() => setSetupStatus(null));

    return () => controller.abort();
  }, []);

  const items = setupStatus?.platform
    ? (setupStatus.platform === 'windows' ? WINDOWS_ITEMS : MACOS_ITEMS)
      .filter(({ id }) => !setupStatus.tools[id])
    : [];

  useEffect(() => {
    if (setupStatus !== undefined) onVisibilityChange?.(items.length > 0);
  }, [items.length, onVisibilityChange, setupStatus]);

  if (!setupStatus?.platform || items.length === 0) return null;

  const { platform } = setupStatus;

  return (
    <section className="mt-9 w-full max-w-2xl text-left" aria-label={t('chat.setup.title')}>
      <div className="mb-2 flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <Warning size={14} className="text-status-warning-foreground" />
        <span>{t('chat.setup.title')}</span>
      </div>
      <div className="overflow-hidden rounded-xl border border-border/60 bg-card/70 shadow-sm">
        {items.map(({ id, tone, labelKey, detailKey, installPromptKey, windowsInstallPromptKey }, index) => {
          const Icon = ITEM_ICONS[id];
          const warning = tone === 'warning';
          const isWindows = platform === 'windows';
          return (
            <div
              key={id}
              className={`flex items-center gap-3 px-4 py-3 ${index > 0 ? 'border-t border-border/50' : ''}`}
            >
              <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${warning ? 'bg-status-warning-muted text-status-warning-foreground' : 'bg-status-info-muted text-status-info-foreground'}`}>
                <Icon size={17} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">{t(labelKey)}</p>
                <p className={`text-xs ${warning ? 'text-status-warning-foreground' : 'text-status-info-foreground'}`}>
                  {t(detailKey)}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => onInstall(t(isWindows && windowsInstallPromptKey ? windowsInstallPromptKey : installPromptKey, {
                  platform: t(platform === 'windows' ? 'chat.setup.platform.windows' : 'chat.setup.platform.macos'),
                  downloadUrl: id === 'officecli'
                    ? 'https://zerone-agent.oss-cn-hangzhou.aliyuncs.com/apps/officecli-win-x64.exe'
                    : `${CDN.APPS}/Git-2.54.0-64-bit.exe`,
                  installDir: '%USERPROFILE%\\.zerone\\bin',
                  installPath: '%USERPROFILE%\\.zerone\\bin\\officecli.exe',
                }))}
              >
                {t('chat.setup.install')}
              </Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
