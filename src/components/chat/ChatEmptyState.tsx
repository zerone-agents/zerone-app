'use client';

import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { FolderOpen } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { useRouter } from 'next/navigation';

interface ChatEmptyStateProps {
  hasDirectory: boolean;
  hasProvider: boolean;
  onSelectFolder: () => void;
  recentProjects?: string[];
  onSelectProject?: (path: string) => void;
}

export function ChatEmptyState({
  hasDirectory,
  hasProvider,
  onSelectFolder,
  recentProjects,
  onSelectProject,
}: ChatEmptyStateProps) {
  const { t } = useTranslation();
  const router = useRouter();

  if (hasDirectory && hasProvider) {
    return (
      <div className="flex flex-1 flex-col items-center justify-end pb-2 px-4">
        {/* Logo */}
        <div className="relative w-24 h-24 mb-4">
          <Image
            src="/yi-one.png"
            alt="Yi-One"
            fill
            sizes="96px"
            className="object-contain"
            priority
          />
        </div>

        {/* Title */}
        <h1 className="text-2xl font-semibold text-foreground mb-2">
          你好，准备就绪
        </h1>

        {/* Subtitle */}
        <p className="text-muted-foreground text-sm text-center max-w-md mb-2">
          开始与 Yi-One 对话。提问、获取代码帮助或探索想法。
        </p>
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
    <div className="flex flex-1 flex-col items-center justify-end pb-2 px-4">
      <div className="relative w-24 h-24 mb-4">
        <Image
          src="/yi-one.png"
          alt="Yi-One"
          fill
          sizes="96px"
          className="object-contain"
          priority
        />
      </div>
      <h1 className="text-2xl font-semibold text-foreground mb-2">
        你好，准备就绪
      </h1>
      <p className="text-muted-foreground text-sm text-center max-w-md mb-2">
        开始与 Yi-One 对话。提问、获取代码帮助或探索想法。
      </p>
    </div>
  );
}
