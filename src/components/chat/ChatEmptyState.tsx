'use client';

import { Button } from '@/components/ui/button';
import { EnvironmentSetupBanner } from '@/components/chat/EnvironmentSetupBanner';
import { useTranslation } from '@/hooks/useTranslation';
import { useAppRouter } from '@/hooks/useAppRouter';

interface ChatEmptyStateProps {
  hasDirectory: boolean;
  hasProvider: boolean;
  onSelectFolder: () => void;
  recentProjects?: string[];
  onSelectProject?: (path: string) => void;
  onInstallTool: (prompt: string) => void;
  onEnvironmentSetupVisibilityChange?: (visible: boolean) => void;
}

export function ChatEmptyState({
  hasDirectory,
  hasProvider,
  onInstallTool,
  onEnvironmentSetupVisibilityChange,
}: ChatEmptyStateProps) {
  const { t } = useTranslation();
  const router = useAppRouter();

  if (hasDirectory && hasProvider) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-4">
        {/* Title */}
        <h1 className="text-2xl font-semibold text-foreground mb-2">
          {t('chat.empty.welcome')}
        </h1>

        {/* Subtitle */}
        <p className="text-muted-foreground text-sm text-center max-w-md mb-2">
          {t('chat.empty.subtitle')}
        </p>
        <EnvironmentSetupBanner onInstall={onInstallTool} onVisibilityChange={onEnvironmentSetupVisibilityChange} />
      </div>
    );
  }

  if (!hasProvider) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8">
        <div className="max-w-sm space-y-4 text-center">
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('chat.empty.noProvider')}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => router.push('/settings#providers')}
            >
              {t('chat.empty.openSetup')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4">
      <h1 className="text-2xl font-semibold text-foreground mb-2">
        {t('chat.empty.welcome')}
      </h1>
      <p className="text-muted-foreground text-sm text-center max-w-md mb-2">
        {t('chat.empty.subtitle')}
      </p>
      <EnvironmentSetupBanner onInstall={onInstallTool} onVisibilityChange={onEnvironmentSetupVisibilityChange} />
    </div>
  );
}
