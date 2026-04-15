"use client";

import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Globe, Book, File, Lock } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";

export function AboutSection() {
  const { t } = useTranslation();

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
            </p>
          </div>
          <Button 
            variant="outline" 
            size="sm" 
            onClick={() => window.electronAPI?.updater?.checkForUpdates?.()}
          >
            {t('settings.checkForUpdates')}
          </Button>
        </div>
      </div>

      {/* Links Section */}
      <div className="rounded-lg border border-border/50 p-4 space-y-1">
        {/* Official Website */}
        <a
          href="https://www.yioneai.cn/"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-3 py-2.5 px-1 text-sm text-muted-foreground hover:text-foreground transition-colors border-b border-border/30 last:border-b-0"
        >
          <Globe size={16} />
          {t('settings.officialWebsite')}
        </a>

        {/* Documentation */}
        <a
          href="https://zcnndghl2ytk.feishu.cn/wiki/VSIBwOPCAiE3RzkE0edcfhoMnJ8"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-3 py-2.5 px-1 text-sm text-muted-foreground hover:text-foreground transition-colors border-b border-border/30 last:border-b-0"
        >
          <Book size={16} />
          {t('settings.documentation')}
        </a>

        {/* Service Agreement */}
        <a 
          href="https://zcnndghl2ytk.feishu.cn/wiki/XlakwaPaSillwnk4FrHcq3i7nP1?fromScene=spaceOverview" 
          target="_blank" 
          rel="noopener noreferrer"
          className="flex items-center gap-3 py-2.5 px-1 text-sm text-muted-foreground hover:text-foreground transition-colors border-b border-border/30 last:border-b-0"
        >
          <File size={16} />
          {t('settings.serviceAgreement')}
        </a>

        {/* Privacy Policy */}
        <a 
          href="https://zcnndghl2ytk.feishu.cn/wiki/ERbqwnGzQinBRfkO5Ooc5AhQnIc?fromScene=spaceOverview" 
          target="_blank" 
          rel="noopener noreferrer"
          className="flex items-center gap-3 py-2.5 px-1 text-sm text-muted-foreground hover:text-foreground transition-colors border-b border-border/30 last:border-b-0"
        >
          <Lock size={16} />
          {t('settings.privacyPolicy')}
        </a>
      </div>
    </div>
  );
}
