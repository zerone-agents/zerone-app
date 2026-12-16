'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { TerminalInstance } from '@/components/terminal/TerminalInstance';
import { useTerminal } from '@/hooks/useTerminal';
import { useTranslation } from '@/hooks/useTranslation';
import type { WorkspaceTab } from '@/lib/workspace/types';

export function TerminalWorkspaceTab(props: {
  tab: Extract<WorkspaceTab, { kind: 'terminal' }>;
  active: boolean;
  workspaceOpen: boolean;
  cwd: string;
  sessionId: string;
}) {
  const { tab, active, workspaceOpen, cwd, sessionId } = props;
  const { t } = useTranslation();
  const [instanceGeneration, setInstanceGeneration] = useState(0);
  const createsWhileActive = active && workspaceOpen;
  const terminal = useTerminal({
    tabId: tab.id,
    sessionId,
    cwd,
    active: createsWhileActive,
  });

  const recreate = async () => {
    setInstanceGeneration(generation => generation + 1);
    await terminal.kill();
  };

  if (!terminal.isElectron || !terminal.available) {
    return (
      <section
        aria-label={t('workspace.terminal')}
        className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground"
      >
        <p role="status">{t('terminal.notAvailable')}</p>
      </section>
    );
  }

  if (!cwd) {
    return (
      <section
        aria-label={t('workspace.terminal')}
        className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground"
      >
        <p role="status">{t('terminal.chooseWorkingDirectory')}</p>
      </section>
    );
  }

  return (
    <section aria-label={t('workspace.terminal')} className="relative h-full min-h-0 flex-1">
      <TerminalInstance
        key={instanceGeneration}
        terminal={terminal}
        active={active && workspaceOpen}
      />
      {terminal.exited && !terminal.error ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 p-4 text-sm text-muted-foreground">
          <p role="status">{t('terminal.exited')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t('terminal.recreate')}
            onClick={() => { void recreate(); }}
          >
            {t('terminal.recreate')}
          </Button>
        </div>
      ) : null}
      {terminal.error ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 p-4 text-sm text-muted-foreground">
          <p role="alert">{t('terminal.createFailed')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t('terminal.retry')}
            onClick={() => { void recreate(); }}
          >
            {t('terminal.retry')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}