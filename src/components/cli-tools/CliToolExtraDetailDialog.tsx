"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTranslation } from "@/hooks/useTranslation";
import type { CliToolRuntimeInfo } from "@/types";
import { CLI_TOOLS_CATALOG } from "@/lib/cli-tools-catalog";

interface CliToolExtraDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runtimeInfo: CliToolRuntimeInfo;
  locale: string;
}

export function CliToolExtraDetailDialog({
  open,
  onOpenChange,
  runtimeInfo,
  locale,
}: CliToolExtraDetailDialogProps) {
  const { t } = useTranslation();
  const isZh = locale === 'zh';

  const catalogDef = CLI_TOOLS_CATALOG.find(c => c.id === runtimeInfo.id);
  const displayName = catalogDef?.name ?? runtimeInfo.id;
  const summary = catalogDef
    ? (isZh ? catalogDef.summaryZh : catalogDef.summaryEn)
    : null;
  const detailIntro = catalogDef?.detailIntro
    ? (isZh ? catalogDef.detailIntro.zh : catalogDef.detailIntro.en)
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{displayName}</DialogTitle>
          <DialogDescription className="sr-only">{t('cliTools.detailIntro')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {detailIntro && (
            <section>
              <h3 className="text-sm font-medium mb-2">{t('cliTools.detailIntro')}</h3>
              <p className="text-sm text-muted-foreground">
                {detailIntro}
              </p>
            </section>
          )}

          {!detailIntro && summary && (
            <section>
              <h3 className="text-sm font-medium mb-2">{t('cliTools.detailIntro')}</h3>
              <p className="text-sm text-muted-foreground">
                {summary}
              </p>
            </section>
          )}

          <section>
            <h3 className="text-sm font-medium mb-2">{t('cliTools.toolInfo')}</h3>
            <div className="text-sm text-muted-foreground space-y-1">
              {runtimeInfo.version && (
                <div className="flex gap-2">
                  <span className="text-foreground/70">{t('cliTools.version')}:</span>
                  <span>{runtimeInfo.version}</span>
                </div>
              )}
              {runtimeInfo.binPath && (
                <div className="flex gap-2">
                  <span className="text-foreground/70 shrink-0">{t('cliTools.path')}:</span>
                  <span className="break-all font-mono text-xs">{runtimeInfo.binPath}</span>
                </div>
              )}
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
