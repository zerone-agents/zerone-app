"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MagnifyingGlass, Lightning, SpinnerGap } from "@/components/ui/icon";
import { SkillListItem, type SkillItem } from "./SkillListItem";
import { SkillPreview, type SkillPreviewItem } from "./SkillPreview";
import { MarketplacePlaceholder } from "./MarketplacePlaceholder";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";

type ViewTab = "local" | "marketplace";

export function SkillsManager() {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [selected, setSelected] = useState<SkillItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [viewTab, setViewTab] = useState<ViewTab>("local");

  const fetchSkills = useCallback(async () => {
    try {
      const res = await fetch("/api/skills?scope=global");
      if (res.ok) {
        const data = await res.json();
        setSkills(data.skills || []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSkills();
  }, [fetchSkills]);

  const filtered = skills.filter(
    (s) =>
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.description.toLowerCase().includes(search.toLowerCase())
  );

  const installedSkills = filtered.filter((s) => s.kind === "agent_skill");
  const commands = filtered.filter((s) => s.kind === "slash_command");

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
        <span className="ml-2 text-sm text-muted-foreground">
          {t('skills.loadingSkills')}
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 mb-4">
        <h3 className="text-lg font-semibold">{t('extensions.skills')}</h3>
        {/* Segmented control */}
        <div className="flex items-center bg-muted rounded-md p-0.5">
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "px-3 py-1 text-xs font-medium rounded h-auto",
              viewTab === "local"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => setViewTab("local")}
          >
            {t('skills.mySkills')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "px-3 py-1 text-xs font-medium rounded h-auto",
              viewTab === "marketplace"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => setViewTab("marketplace")}
          >
            {t('skills.marketplace')}
          </Button>
        </div>
      </div>

      {/* Main content */}
      {viewTab === "marketplace" ? (
        <MarketplacePlaceholder />
      ) : (
        <div className="flex gap-4 flex-1 min-h-0">
          {/* Left: skill list */}
          <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg overflow-hidden">
            <div className="p-2 border-b border-border">
              <div className="relative">
                <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder={t('skills.searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-7 h-8 text-sm"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto min-h-0">
              <div className="p-1">
                {installedSkills.length > 0 && (
                  <div className="mb-1">
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      {t('skills.installedCount', { count: installedSkills.length })}
                    </span>
                    {installedSkills.map((skill) => (
                      <SkillListItem
                        key={skill.filePath}
                        skill={skill}
                        selected={selected?.filePath === skill.filePath}
                        onSelect={() => setSelected(skill)}
                      />
                    ))}
                  </div>
                )}
                {commands.length > 0 && (
                  <div className="mb-1">
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      {t('skills.commandsCount', { count: commands.length })}
                    </span>
                    {commands.map((skill) => (
                      <SkillListItem
                        key={skill.filePath}
                        skill={skill}
                        selected={selected?.filePath === skill.filePath}
                        onSelect={() => setSelected(skill)}
                      />
                    ))}
                  </div>
                )}
                {filtered.length === 0 && (
                  <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                    <Lightning size={32} className="opacity-40" />
                    <p className="text-xs">
                      {t('skills.noSkillsFound')}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: read-only preview */}
          <div className="flex-1 min-w-0 border border-border rounded-lg overflow-hidden">
            {selected ? (
              <SkillPreview skill={selected as SkillPreviewItem} />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
                <Lightning size={48} className="opacity-30" />
                <div className="text-center">
                  <p className="text-sm font-medium">{t('skills.noSkillSelected')}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
