"use client";

import { Button } from "@/components/ui/button";
import { useTranslation } from "@/hooks/useTranslation";
import { MarkdownContent } from "@/components/ui/markdown-content";
import { SafeLink, NoDownloadImg, resolveRelativeImagePaths } from "@/lib/markdown-helpers";

export interface SkillPreviewItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "zerone";
  filePath: string;
}

interface SkillPreviewProps {
  skill: SkillPreviewItem;
  onUninstall?: () => void;
}

export function SkillPreview({ skill, onUninstall }: SkillPreviewProps) {
  const { t } = useTranslation();
  const renderedContent = skill.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const titleMatch = renderedContent.match(/^#\s+(.+)/);
  const title = titleMatch ? titleMatch[1].trim() : null;
  const bodyContent = titleMatch
    ? renderedContent.replace(/^#\s+.+\n?/, "")
    : renderedContent;

  const dir = skill.filePath.includes('/') ? skill.filePath.substring(0, skill.filePath.lastIndexOf('/')) : '';
  const resolvedBody = dir ? resolveRelativeImagePaths(bodyContent, dir) : bodyContent;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">{title || skill.name}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {t(skill.source === "global" ? "skills.sourceGlobal" : "skills.sourceZerone")}
        </span>
        {onUninstall && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onUninstall}>
            {t("skills.uninstallSkill")}
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words text-sm">
        <MarkdownContent variant="simple"
          components={{ a: SafeLink, img: NoDownloadImg }}
        >
          {resolvedBody}
        </MarkdownContent>
      </div>
    </div>
  );
}
