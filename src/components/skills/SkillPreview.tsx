"use client";

import { MarkdownContent } from "@/components/ui/markdown-content";
import { SafeLink, NoDownloadImg, resolveRelativeImagePaths } from "@/lib/markdown-helpers";

export interface SkillPreviewItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "zerone" | "project";
  filePath: string;
}

interface SkillPreviewProps {
  skill: SkillPreviewItem;
}

export function SkillPreview({ skill }: SkillPreviewProps) {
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
          {skill.source === "global" ? "Global" : skill.source === "zerone" ? "Zerone" : "Project"}
        </span>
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
