"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Copy, ArrowSquareOut } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { openExternal } from "@/lib/shell";
import type { CliToolDefinition, CliToolPlatform } from "@/types";

interface CliToolDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tool: CliToolDefinition;
  locale: string;
  platform?: string;
}

export function CliToolDetailDialog({
  open,
  onOpenChange,
  tool,
  locale,
  platform,
}: CliToolDetailDialogProps) {
  const { t } = useTranslation();
  const isZh = locale === 'zh';

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const availableMethods = platform
    ? tool.installMethods.filter(m => m.platforms.includes(platform as CliToolPlatform))
    : tool.installMethods;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tool.name}</DialogTitle>
          <DialogDescription className="sr-only">{isZh ? tool.detailIntro.zh : tool.detailIntro.en}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-5">
          {/* Intro */}
          <section>
            <h3 className="text-sm font-medium mb-2">{t('cliTools.detailIntro')}</h3>
            <p className="text-sm text-muted-foreground">
              {isZh ? tool.detailIntro.zh : tool.detailIntro.en}
            </p>
          </section>

          {/* Use cases */}
          <section>
            <h3 className="text-sm font-medium mb-2">{t('cliTools.useCases')}</h3>
            <ul className="text-sm text-muted-foreground list-disc list-inside space-y-1">
              {(isZh ? tool.useCases.zh : tool.useCases.en).map((uc, i) => (
                <li key={i}>{uc}</li>
              ))}
            </ul>
          </section>

          {/* Guide steps */}
          <section>
            <h3 className="text-sm font-medium mb-2">{t('cliTools.guideSteps')}</h3>
            <ol className="text-sm text-muted-foreground list-decimal list-inside space-y-1">
              {(isZh ? tool.guideSteps.zh : tool.guideSteps.en).map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </section>

          {/* Example prompts */}
          <section>
            <h3 className="text-sm font-medium mb-2">{t('cliTools.examplePrompts')}</h3>
            <div className="space-y-2">
              {tool.examplePrompts.map((ep, i) => (
                <div key={i} className="rounded-md border bg-muted/30 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium mb-1">{ep.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {isZh ? ep.promptZh : ep.promptEn}
                      </p>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => copyToClipboard(isZh ? ep.promptZh : ep.promptEn)}
                        title={t('cliTools.copy')}
                      >
                        <Copy size={12} />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {availableMethods.length > 0 && (
            <section>
              <h3 className="text-sm font-medium mb-2">{t('cliTools.manualInstall')}</h3>
              <p className="text-xs text-muted-foreground mb-2">{t('cliTools.manualInstallDescription')}</p>
              <div className="space-y-2">
                {availableMethods.map((method) => (
                  <div key={method.method} className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2">
                    <code className="flex-1 text-xs break-all">{method.command}</code>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 shrink-0"
                      onClick={() => copyToClipboard(method.command)}
                      title={t('cliTools.copy')}
                    >
                      <Copy size={14} />
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Links */}
          {(tool.homepage || tool.repoUrl || tool.officialDocsUrl) && (
            <section className="flex flex-wrap gap-2 pt-2 border-t">
              {tool.homepage && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => openExternal(tool.homepage!)}
                  className="h-auto p-0 text-primary cursor-pointer"
                >
                  <ArrowSquareOut size={12} />
                  {t('cliTools.homepage')}
                </Button>
              )}
              {tool.repoUrl && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => openExternal(tool.repoUrl!)}
                  className="h-auto p-0 text-primary cursor-pointer"
                >
                  <ArrowSquareOut size={12} />
                  GitHub
                </Button>
              )}
              {tool.officialDocsUrl && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => openExternal(tool.officialDocsUrl!)}
                  className="h-auto p-0 text-primary cursor-pointer"
                >
                  <ArrowSquareOut size={12} />
                  {t('cliTools.docs')}
                </Button>
              )}
            </section>
          )}
        </div>

      </DialogContent>
    </Dialog>
  );
}
