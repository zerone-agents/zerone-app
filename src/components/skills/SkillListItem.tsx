"use client";

import { useState } from "react";
import { Lightning, Medal, UsersThree } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type SkillCategory = "expert" | "community" | "custom";

export interface SkillItem {
  settingKey: string;
  targetId?: string;
  isCloud: boolean;
  name: string;
  description: string;
  content?: string;
  source: "global" | "zerone" | "cloud";
  reason?: string;
  filePath?: string;
}

interface SkillListItemProps {
  skill: SkillItem;
  category: SkillCategory;
  selected: boolean;
  onSelect: () => void;
}

const CATEGORY_ICONS: Record<SkillCategory, typeof Lightning> = {
  expert: Medal,
  community: UsersThree,
  custom: Lightning,
};

export function SkillListItem({ skill, category, selected, onSelect }: SkillListItemProps) {
  const [hovered, setHovered] = useState(false);
  const Icon = CATEGORY_ICONS[category] ?? Lightning;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={cn(
            "flex items-center gap-2 rounded-md px-3 py-2 cursor-pointer transition-colors",
            selected
              ? "bg-accent text-accent-foreground"
              : "hover:bg-accent/50"
          )}
          onClick={onSelect}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <Icon size={16} className="shrink-0 text-muted-foreground" />
          <div className={cn("flex-1 min-w-0", hovered && "min-w-0")}>
            <span className="text-sm font-medium truncate block">{skill.name}</span>
            <p className="text-xs text-muted-foreground truncate">
              {skill.description}
            </p>
          </div>
        </div>
      </TooltipTrigger>
      {hovered && (
        <TooltipContent side="right" className="max-w-sm">
          <p className="text-xs">{skill.description}</p>
        </TooltipContent>
      )}
    </Tooltip>
  );
}
