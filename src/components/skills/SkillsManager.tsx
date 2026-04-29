"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MagnifyingGlass, Lightning, SpinnerGap, ArrowSquareOut, Storefront } from "@/components/ui/icon";
import { SkillListItem, type SkillItem } from "./SkillListItem";
import { SkillPreview, type SkillPreviewItem } from "./SkillPreview";
import { MarketplacePlaceholder } from "./MarketplacePlaceholder";
import { UninstallSkillDialog } from "./UninstallSkillDialog";
import { useTranslation } from "@/hooks/useTranslation";
import { openExternal } from "@/lib/shell";
import { cn } from "@/lib/utils";

type ViewTab = "local" | "marketplace" | "agent";

const SOURCE_LABELS: Record<string, string> = {
  global: "Global",
  yione: "YiOne",
  project: "Project",
};

export function SkillsManager() {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [selected, setSelected] = useState<SkillItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [viewTab, setViewTab] = useState<ViewTab>("local");
  const [uninstallSkill, setUninstallSkill] = useState<string | null>(null);
  const [selectedAgentSkill, setSelectedAgentSkill] = useState<SkillItem | null>(null);
  const [agentSearch, setAgentSearch] = useState("");
  const [previewReloadKey, setPreviewReloadKey] = useState(0);

  const fetchSkills = useCallback(async () => {
    try {
      const res = await fetch("/api/skills?scope=global");
      if (res.ok) {
        const data = await res.json();
        setSkills(data.skills || []);
        return data.skills || [];
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
    return [];
  }, []);

  const handleAgentSkillVersionChanged = useCallback(async (skillName: string) => {
    const updated = await fetchSkills();
    const refreshed = (updated as SkillItem[]).find(s => s.name === skillName);
    if (refreshed) {
      setSelectedAgentSkill({ ...refreshed });
      setPreviewReloadKey(k => k + 1);
    } else {
      const retry = await fetchSkills();
      const retrySkill = (retry as SkillItem[]).find(s => s.name === skillName);
      if (retrySkill) {
        setSelectedAgentSkill({ ...retrySkill });
        setPreviewReloadKey(k => k + 1);
      }
    }
  }, [fetchSkills]);

  useEffect(() => {
    fetchSkills();
  }, [fetchSkills]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        fetchSkills();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [fetchSkills]);

  useEffect(() => {
    const handleUninstallSkill = (e: Event) => {
      const customEvent = e as CustomEvent;
      setUninstallSkill(customEvent.detail);
    };
    window.addEventListener("uninstall-skill", handleUninstallSkill);
    return () => window.removeEventListener("uninstall-skill", handleUninstallSkill);
  }, []);

  const filtered = skills
    .filter(s => s.source !== "yione")
    .filter(
      (s) =>
        s.name.toLowerCase().includes(search.toLowerCase()) ||
        s.description.toLowerCase().includes(search.toLowerCase())
    );

  const grouped = new Map<string, SkillItem[]>();
  for (const skill of filtered) {
    const group = skill.source;
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group)!.push(skill);
  }

  const agentSkillList = skills
    .filter(s => s.source === "yione")
    .filter(s =>
      s.name.toLowerCase().includes(agentSearch.toLowerCase()) ||
      s.description.toLowerCase().includes(agentSearch.toLowerCase())
    );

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
      <div className="flex items-center gap-3 mb-4">
        <h3 className="text-lg font-semibold">{t('extensions.skills')}</h3>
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
              viewTab === "agent"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => setViewTab("agent")}
          >
            {t('skills.agentSkills')}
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
        <div className="flex-1" />
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => openExternal('https://www.zerone.market/zh')}
            className="text-sm text-status-info-foreground hover:text-status-info-foreground/80 font-semibold flex items-center gap-1.5 h-auto py-1 px-2 cursor-pointer"
          >
            <Storefront size={14} />
            <span>Skill Market</span>
            <ArrowSquareOut size={10} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => openExternal('https://github.com/Zerone-Agent/agent-use-skills')}
            className="text-sm text-muted-foreground hover:text-foreground font-semibold flex items-center gap-1.5 h-auto py-1 px-2 cursor-pointer"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" className="shrink-0">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>
            </svg>
            <span>Agent-Use Skills</span>
            <ArrowSquareOut size={10} />
          </Button>
        </div>
      </div>

      {viewTab === "agent" ? (
        <div className="flex gap-4 flex-1 min-h-0">
          <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg overflow-hidden">
            <div className="p-2 border-b border-border">
              <div className="relative">
                <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder={t('skills.searchPlaceholder')}
                  value={agentSearch}
                  onChange={(e) => setAgentSearch(e.target.value)}
                  className="pl-7 h-8 text-sm"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto min-h-0">
              <div className="p-1">
                {agentSkillList.length > 0 ? (
                  <>
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      YiOne ({agentSkillList.length})
                    </span>
                    {agentSkillList.map((skill) => (
                      <SkillListItem
                        key={skill.filePath}
                        skill={skill}
                        selected={selectedAgentSkill?.filePath === skill.filePath}
                        onSelect={() => setSelectedAgentSkill(skill)}
                      />
                    ))}
                  </>
                ) : (
                  <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                    <Lightning size={32} className="opacity-40" />
                    <p className="text-xs">{t('skills.noSkillsFound')}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1 min-w-0 border border-border rounded-lg overflow-hidden">
            {selectedAgentSkill ? (
              <SkillPreview
                key={previewReloadKey}
                skill={selectedAgentSkill as SkillPreviewItem}
                onVersionChanged={() => handleAgentSkillVersionChanged(selectedAgentSkill.name)}
              />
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
      ) : viewTab === "marketplace" ? (
        <MarketplacePlaceholder
          installedSkillNames={skills.map((s) => s.name)}
          onInstalled={fetchSkills}
        />
      ) : (
        <div className="flex gap-4 flex-1 min-h-0">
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
                {filtered.length > 0 ? (
                  Array.from(grouped.entries()).map(([source, items]) => (
                    <div key={source} className="mb-1">
                      <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                        {SOURCE_LABELS[source] || source} ({items.length})
                      </span>
                      {items.map((skill) => (
                        <SkillListItem
                          key={skill.filePath}
                          skill={skill}
                          selected={selected?.filePath === skill.filePath}
                          onSelect={() => setSelected(skill)}
                        />
                      ))}
                    </div>
                  ))
                ) : (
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
      <UninstallSkillDialog
        open={uninstallSkill !== null}
        onOpenChange={(open) => { if (!open) setUninstallSkill(null); }}
        skillName={uninstallSkill || ""}
        onConfirm={() => {
          fetchSkills();
          setSelected(null);
          setSelectedAgentSkill(null);
        }}
      />
    </div>
  );
}
