"use client";

import { Button } from "@/components/ui/button";
import { useTranslation } from "@/hooks/useTranslation";
import { MarkdownContent } from "@/components/ui/markdown-content";
import { SafeLink, NoDownloadImg, resolveRelativeImagePaths } from "@/lib/markdown-helpers";

export interface SkillPreviewItem {
  name: string;
  description: string;
  content?: string;
  source: "global" | "zerone" | "cloud";
  reason?: string;
  filePath?: string;
}

interface SkillPreviewProps {
  skill: SkillPreviewItem;
  onUninstall?: () => void;
  onFallback?: () => void;
}

export function SkillPreview({ skill, onUninstall, onFallback }: SkillPreviewProps) {
  const { t } = useTranslation();
  const content = skill.content ?? "";
  const renderedContent = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const titleMatch = renderedContent.match(/^#\s+(.+)/);
  const title = titleMatch ? titleMatch[1].trim() : null;
  const bodyContent = titleMatch
    ? renderedContent.replace(/^#\s+.+\n?/, "")
    : renderedContent;

  const filePath = skill.filePath ?? "";
  const dir = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : '';
  const resolvedBody = dir ? resolveRelativeImagePaths(bodyContent, dir) : bodyContent;
  const sourceLabelKey = skill.source === "global"
    ? "skills.sourceGlobal"
    : skill.source === "cloud"
    ? "skills.sourceCloud"
    : "skills.sourceZerone";

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">{title || skill.name}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {t(sourceLabelKey)}
        </span>
        {onFallback && skill.reason === "missing" && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={onFallback}>
            {t("skills.fallbackSkill")}
          </Button>
        )}
        {onUninstall && (
          <Button size="sm" variant="ghost" className={onFallback && skill.reason === "missing" ? "" : "ml-auto"} onClick={onUninstall}>
            {t("skills.uninstallSkill")}
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words text-sm">
        {!content && skill.reason === "missing" ? (
          <p className="text-muted-foreground">{t("agents.skills.missing")}</p>
        ) : (
          <MarkdownContent variant="simple"
            components={{ a: SafeLink, img: NoDownloadImg }}
          >
            {resolvedBody}
          </MarkdownContent>
        )}
      </div>
    </div>
  );
}
