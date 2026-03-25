"use client";

import { Lightning } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export interface SkillItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  kind: "agent_skill" | "slash_command";
  filePath: string;
}

interface SkillListItemProps {
  skill: SkillItem;
  selected: boolean;
  onSelect: () => void;
}

export function SkillListItem({ skill, selected, onSelect }: SkillListItemProps) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md px-3 py-2 cursor-pointer transition-colors",
        selected
          ? "bg-accent text-accent-foreground"
          : "hover:bg-accent/50"
      )}
      onClick={onSelect}
    >
      <Lightning size={16} className="shrink-0 text-muted-foreground" />
      <div className="flex-1 min-w-0">
        <span className="text-sm font-medium truncate block">/{skill.name}</span>
        <p className="text-xs text-muted-foreground truncate">
          {skill.description}
        </p>
      </div>
    </div>
  );
}
