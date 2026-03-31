'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { DependencyCheck } from './DependencyCheck';
import { InstallProgress } from './InstallProgress';
import type { DependencyStatus } from '@/lib/installers/types';

interface LogEntry {
  name: string;
  message: string;
}

interface SetupWizardProps {
  onComplete?: () => void;
}

const DEPENDENCY_DISPLAY_NAMES: Record<string, string> = {
  git: 'Git',
  node: 'Node.js',
  claude: 'Claude CLI',
};

export function SetupWizard({ onComplete }: SetupWizardProps) {
  const [statuses, setStatuses] = useState<DependencyStatus[]>([]);
  const [checking, setChecking] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [installingName, setInstallingName] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hasMissing, setHasMissing] = useState(false);
  const checkedRef = useRef(false);
  const { t, locale } = useTranslation();

  const checkDependencies = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch('/api/setup/dependencies');
      if (res.ok) {
        const data = await res.json();
        setStatuses(data.statuses);
        setHasMissing(data.hasMissing);
      } else {
        setError(t('setup.wizard.checkFailed'));
      }
    } catch (e) {
      setError(`${t('setup.wizard.checkFailed')}: ${e}`);
    }
    setChecking(false);
  }, [t]);

  useEffect(() => {
    if (checkedRef.current) return;
    checkedRef.current = true;
    setTimeout(checkDependencies, 0);
  }, [checkDependencies]);

  const handleInstall = async () => {
    setInstalling(true);
    setError(null);
    setLogs([]);

    try {
      const res = await fetch('/api/setup/dependencies/install', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ locale }),
      });
      if (res.ok) {
        let currentModule: string | null = null;
        const reader = res.body?.getReader();
        if (reader) {
          const decoder = new TextDecoder();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const text = decoder.decode(value);
            const lines = text.split('\n').filter(Boolean);
            for (const line of lines) {
              try {
                const data = JSON.parse(line);
                if (data.name) {
                  if (currentModule && currentModule !== data.name) {
                    await checkDependencies();
                  }
                  currentModule = data.name;
                  setInstallingName(data.name);
                  setLogs(prev => [...prev, { name: data.name, message: data.message }]);
                }
                if (data.done) {
                  await checkDependencies();
                }
              } catch {
                // Skip non-JSON lines
              }
            }
          }
        }
      } else {
        const data = await res.json();
        setError(data.error || t('setup.wizard.installFailed'));
      }
    } catch (e) {
      setError(`${t('setup.wizard.installFailed')}: ${e}`);
    }

    setInstalling(false);
    setInstallingName(null);
  };

  const incompatibleNode = statuses.find(
    s => s.name === 'node' && !s.installed && s.version && parseInt(s.version.split('.')[0], 10) < 20
  );

  return (
    <div className="flex flex-col gap-4 p-6 max-w-2xl mx-auto w-full">
      <div className="text-center">
        <h2 className="text-lg font-semibold">{t('setup.wizard.title')}</h2>
        <p className="text-sm text-muted-foreground mt-1">
          {t('setup.wizard.description')}
        </p>
      </div>

      {checking ? (
        <div className="flex items-center justify-center py-8">
          <SpinnerGap className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {statuses.map(status => (
              <DependencyCheck
                key={status.name}
                status={status}
                displayName={DEPENDENCY_DISPLAY_NAMES[status.name] || status.name}
                isInstalling={installing && installingName === status.name}
              />
            ))}
          </div>

          {error && (
            <div className="bg-status-error-muted text-status-error-foreground rounded-lg p-2 text-sm">
              {error}
            </div>
          )}

          <InstallProgress logs={logs} />

          {incompatibleNode && !installing && (
            <div className="bg-status-error-muted text-status-error-foreground rounded-lg p-3 text-sm font-medium text-center">
              {t('setup.wizard.nodeTooOld', { version: incompatibleNode.version || 'unknown' })}
            </div>
          )}

          {hasMissing && !installing && !incompatibleNode && (
            <Button onClick={handleInstall} className="flex-1">
              {t('setup.wizard.installMissing')}
            </Button>
          )}

          {!hasMissing && !installing && !checking && (
            <Button onClick={() => onComplete?.()} className="flex-1" variant="default">
              {t('setup.wizard.enterMain')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}