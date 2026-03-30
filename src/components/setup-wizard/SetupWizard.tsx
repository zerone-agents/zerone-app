'use client';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { SpinnerGap } from '@/components/ui/icon';
import { DependencyCheck } from './DependencyCheck';
import { InstallProgress } from './InstallProgress';
import type { DependencyStatus } from '@/lib/installers/types';

interface LogEntry {
  name: string;
  message: string;
}

interface SetupWizardProps {
  onComplete?: () => void;
  onSkip?: () => void;
}

const DEPENDENCY_DISPLAY_NAMES: Record<string, string> = {
  git: 'Git',
  node: 'Node.js',
  claude: 'Claude CLI',
};

export function SetupWizard({ onComplete, onSkip }: SetupWizardProps) {
  const [statuses, setStatuses] = useState<DependencyStatus[]>([]);
  const [checking, setChecking] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [installingName, setInstallingName] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hasMissing, setHasMissing] = useState(false);
  const checkedRef = useRef(false);

  const checkDependencies = async () => {
    setChecking(true);
    try {
      const res = await fetch('/api/setup/dependencies');
      if (res.ok) {
        const data = await res.json();
        setStatuses(data.statuses);
        setHasMissing(data.hasMissing);
      } else {
        setError('检测失败');
      }
    } catch (e) {
      setError(`检测失败: ${e}`);
    }
    setChecking(false);
  };

  useEffect(() => {
    if (checkedRef.current) return;
    checkedRef.current = true;
    checkDependencies();
  }, []);

  const handleInstall = async () => {
    setInstalling(true);
    setError(null);
    setLogs([]);

    try {
      const res = await fetch('/api/setup/dependencies/install', { method: 'POST' });
      if (res.ok) {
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
                  setInstallingName(data.name);
                  setLogs(prev => [...prev, { name: data.name, message: data.message }]);
                }
                if (data.done) {
                  await checkDependencies();
                  if (!data.hasMissing) {
                    onComplete?.();
                  }
                }
              } catch {
                // Skip non-JSON lines
              }
            }
          }
        }
      } else {
        const data = await res.json();
        setError(data.error || '安装失败');
      }
    } catch (e) {
      setError(`安装失败: ${e}`);
    }

    setInstalling(false);
    setInstallingName(null);
  };

  return (
    <div className="flex flex-col gap-4 p-6 max-w-md mx-auto">
      <div className="text-center">
        <h2 className="text-lg font-semibold">Yi-One 依赖检查</h2>
        <p className="text-sm text-muted-foreground mt-1">
          以下工具是 Yi-One 正常运行所必需的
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

          <div className="flex gap-2 mt-4">
            {hasMissing && !installing && (
              <Button onClick={handleInstall} className="flex-1">
                安装缺少的工具
              </Button>
            )}
            {!installing && (
              <Button variant="outline" onClick={onSkip} className="flex-1">
                跳过，稍后安装
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}