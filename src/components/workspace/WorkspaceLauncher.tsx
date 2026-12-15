'use client';

import { Brain, File, Globe, Terminal } from '@/components/ui/icon';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { translate, type TranslationKey } from '@/i18n';
import { canOpenWorkspaceMemory, openWorkspaceMemory } from '@/lib/workspace/memory';
import type { WorkspaceTabKind } from '@/lib/workspace/types';

interface WorkspaceLauncherProps {
  controller: RightWorkspaceController;
  terminalAvailable: boolean;
}

interface LauncherOption {
  key: WorkspaceTabKind | 'memory';
  label: TranslationKey;
  description: TranslationKey;
  icon: typeof File;
  onSelect: () => void;
}

export function WorkspaceLauncher({ controller, terminalAvailable }: WorkspaceLauncherProps) {
  const { sessionId, workingDirectory } = usePanel();
  const { locale } = useTranslation();
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params);
  const options: LauncherOption[] = [
    {
      key: 'file',
      label: 'workspace.files',
      description: 'workspace.filesDescription',
      icon: File,
      onSelect: () => controller.createTab('file'),
    },
    {
      key: 'browser',
      label: 'workspace.browser',
      description: 'workspace.browserDescription',
      icon: Globe,
      onSelect: () => controller.createTab('browser'),
    },
  ];
  if (canOpenWorkspaceMemory(workingDirectory)) {
    options.push({
      key: 'memory',
      label: 'workspace.memory',
      description: 'workspace.memoryDescription',
      icon: Brain,
      onSelect: () => { void openWorkspaceMemory(controller, sessionId, workingDirectory); },
    });
  }
  if (terminalAvailable) {
    options.push({
      key: 'terminal',
      label: 'workspace.terminal',
      description: 'workspace.terminalDescription',
      icon: Terminal,
      onSelect: () => controller.createTab('terminal'),
    });
  }

  return (
    <section
      aria-label={t('workspace.launcherHint')}
      className="flex h-full min-h-0 flex-1 items-center justify-center overflow-auto p-6"
    >
      <div className="w-full max-w-lg">
        <p className="mb-4 text-sm text-muted-foreground">{t('workspace.launcherHint')}</p>
        <div className="grid gap-2">
          {options.map(option => {
            const Icon = option.icon;
            return (
              <button
                key={option.key}
                type="button"
                aria-label={t(option.label)}
                aria-describedby={`workspace-launcher-${option.key}-description`}
                onClick={option.onSelect}
                className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/60 bg-background px-4 py-3 text-left outline-none transition-colors hover:border-border hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <Icon size={18} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">{t(option.label)}</span>
                  <span
                    id={`workspace-launcher-${option.key}-description`}
                    className="mt-0.5 block text-xs text-muted-foreground"
                  >
                    {t(option.description)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}