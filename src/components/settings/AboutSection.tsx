"use client";

import Image from "next/image";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Globe, Book, File, Lock, SpinnerGap } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { useUpdater } from "@/hooks/useUpdater";

export function AboutSection() {
  const { t } = useTranslation();
  const { status, info, checkForUpdates } = useUpdater();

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
      {/* Logo & Brand */}
      <div className="flex flex-col items-center justify-center py-8">
        {/* lint-allow-raw-color: static brand logo */}
        <Image
          src="/yi-one.png"
          alt="Yi-One"
          width={114}
          height={114}
          className="w-[114px] h-[114px] rounded-lg mb-4"
          style={{ boxShadow: '6px 10px 30px -3px rgb(0 0 0 / 0.1)' }}
          priority
        />
        <h2 className="text-[28px] font-semibold">Yi-One</h2>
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
          <Button
            variant="outline"
            size="sm"
            disabled={status === 'checking'}
            onClick={checkForUpdates}
          >
            {status === 'checking' && <SpinnerGap size={14} className="mr-1 animate-spin" />}
            {t('settings.checkForUpdates')}
          </Button>
        </div>
      </div>

      {/* Links Section */}
      <div className="rounded-lg border border-border/50 p-4 space-y-1">
        {([
          { href: 'https://agent-use.zerone.life/', icon: <Globe size={16} />, label: t('settings.officialWebsite') },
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
