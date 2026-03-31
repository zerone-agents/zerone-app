'use client';

import { Check, X, SpinnerGap } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { DependencyStatus } from '@/lib/installers/types';

interface DependencyCheckProps {
  status: DependencyStatus;
  displayName: string;
  isInstalling?: boolean;
}

export function DependencyCheck({ status, displayName, isInstalling }: DependencyCheckProps) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-3 py-2">
      <div className="flex-shrink-0">
        {isInstalling ? (
          <SpinnerGap className="size-5 animate-spin text-primary" />
        ) : status.installed ? (
          <Check className="size-5 text-status-success-foreground" />
        ) : (
          <X className="size-5 text-status-error-foreground" />
        )}
      </div>
      <div className="flex-1">
        <span className="font-medium">{displayName}</span>
        {status.version && (
          <span className="ml-2 text-xs text-muted-foreground">
            v{status.version}
          </span>
        )}
      </div>
      <div className="flex-shrink-0">
        <span
          className={cn(
            'text-xs px-2 py-0.5 rounded',
            isInstalling && 'bg-primary/10 text-primary',
            status.installed && !isInstalling && 'bg-status-success-muted text-status-success-foreground',
            !status.installed && !isInstalling && 'bg-status-error-muted text-status-error-foreground'
          )}
        >
          {isInstalling ? t('setup.wizard.installing') : status.installed ? t('setup.wizard.installed') : t('setup.wizard.notInstalled')}
        </span>
      </div>
    </div>
  );
}