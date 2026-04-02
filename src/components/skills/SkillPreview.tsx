"use client";

import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";

const streamdownPlugins = { cjk, code };

export interface SkillPreviewItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  kind: "agent_skill" | "slash_command";
  filePath: string;
}

interface SkillPreviewProps {
  skill: SkillPreviewItem;
}

export function SkillPreview({ skill }: SkillPreviewProps) {
  // Strip YAML front matter from rendered content
  const renderedContent = skill.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

  // Extract first heading as title (e.g. "# Slidev - Presentation Slides")
  const titleMatch = renderedContent.match(/^#\s+(.+)/);
  const title = titleMatch ? titleMatch[1].trim() : null;

  // Remove the first heading from rendered content to avoid duplication
  const bodyContent = titleMatch
    ? renderedContent.replace(/^#\s+.+\n?/, "")
    : renderedContent;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">{title || `/${skill.name}`}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {skill.source === "global" ? "Global" : "Project"}
        </span>
        {skill.kind === "agent_skill" && (
          <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-status-info-muted text-status-info-foreground">
            Skill
          </span>
        )}
        <div className="flex-1" />
        <span className="text-xs text-muted-foreground truncate max-w-[300px]" title={skill.filePath}>
          {skill.filePath}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words">
        <Streamdown
          className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-6 [&_ol]:pl-6"
          plugins={streamdownPlugins}
        >
          {bodyContent}
        </Streamdown>
      </div>
    </div>
  );
}
