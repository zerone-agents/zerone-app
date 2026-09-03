"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Globe, Book, File, Lock, SpinnerGap } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { useUpdater } from "@/hooks/useUpdater";

const OFFICIAL_WEBSITE_URLS = {
  zh: 'https://www.zerone.run/zh/app',
  en: 'https://www.zerone.run/en/app',
} as const;

export function AboutSection() {
  const { t, locale } = useTranslation();
  const { enabled, status, info, checkForUpdates } = useUpdater();
  const officialWebsiteUrl = OFFICIAL_WEBSITE_URLS[locale];

  const statusText =
    status === 'checking'
      ? t('settings.checking')
      : status === 'downloading'
        ? t('update.downloadingStatus')
        : status === 'downloaded'
          ? t('update.readyStatus', { version: info?.version || '' })
          : status === 'available'
            ? info?.version
              ? t('settings.updateAvailable', { version: info.version })
              : null
            : status === 'error'
              ? t('update.failedStatus')
              : status === 'not-available'
                ? t('settings.latestVersion')
                : null;

  const statusColor = status === 'error' ? 'text-destructive' : 'text-primary';

  return (
    <div className="space-y-6">
      {/* Brand */}
      <div className="flex flex-col items-center justify-center py-4">
        <h2 className="text-[28px] font-semibold">Zerone</h2>
      </div>
      {/* Version & Update */}
      <div className="rounded-lg border border-border/50 p-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-medium">{t('settings.currentVersion')}</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              v{process.env.NEXT_PUBLIC_APP_VERSION || '0.0.0'}
              {statusText && (
                <span className={cn('ml-2', statusColor)}>{statusText}</span>
              )}
            </p>
          </div>
          {enabled && (
            <Button
              variant="outline"
              size="sm"
              disabled={status === 'checking'}
              onClick={checkForUpdates}
            >
              {status === 'checking' && <SpinnerGap size={14} className="mr-1 animate-spin" />}
              {t('settings.checkForUpdates')}
            </Button>
          )}
        </div>
      </div>

      {/* Links Section */}
      <div className="rounded-lg border border-border/50 p-4 space-y-1">
        {([
          { href: officialWebsiteUrl, icon: <Globe size={16} />, label: t('settings.officialWebsite') },
          { icon: <Book size={16} />, label: t('settings.documentation') },
          { icon: <File size={16} />, label: t('settings.serviceAgreement') },
          { icon: <Lock size={16} />, label: t('settings.privacyPolicy') },
        ] as const).map((item) => {
          const content = (
            <>
              {item.icon}
              {item.label}
            </>
          );
          const className = 'flex items-center gap-3 py-2.5 px-1 text-sm text-foreground opacity-60 hover:opacity-100 transition-opacity border-b border-border/30 last:border-b-0';

          if ('href' in item) {
            return (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className={className}
              >
                {content}
              </a>
            );
          }

          return (
            <div key={item.label} className={className}>
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
