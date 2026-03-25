"use client";

import { useTranslation } from "@/hooks/useTranslation";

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
  const { t } = useTranslation();

  // Strip YAML front matter from rendered content
  const renderedContent = skill.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">/{skill.name}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {skill.source === "global" ? "Global" : "Project"}
        </span>
        {skill.kind === "agent_skill" && (
          <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-blue-500/10 text-blue-500">
            Skill
          </span>
        )}
        <div className="flex-1" />
        <span className="text-xs text-muted-foreground truncate max-w-[300px]" title={skill.filePath}>
          {skill.filePath}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        <pre className="whitespace-pre-wrap text-sm leading-relaxed font-mono text-foreground">
          {renderedContent}
        </pre>
      </div>
    </div>
  );
}
