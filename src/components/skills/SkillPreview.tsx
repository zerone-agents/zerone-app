"use client";

import { MarkdownContent } from "@/components/ui/markdown-content";
import { SafeLink, NoDownloadImg } from "@/lib/streamdown-helpers";

export interface SkillPreviewItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "yione" | "project";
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

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">{title || skill.name}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {skill.source === "global" ? "Global" : skill.source === "yione" ? "YiOne" : "Project"}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words text-sm">
        <MarkdownContent variant="simple" className="size-full"
          components={{ a: SafeLink, img: NoDownloadImg }}
        >
          {bodyContent}
        </MarkdownContent>
      </div>
    </div>
  );
}
