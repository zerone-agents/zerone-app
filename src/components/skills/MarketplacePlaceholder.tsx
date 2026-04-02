"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { MagnifyingGlass, Storefront, SpinnerGap, Check, DownloadSimple, ArrowsClockwise } from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { InstallSkillDialog } from "./InstallSkillDialog";

const streamdownPlugins = { cjk, code };

interface MarketplaceSkill {
  name: string;
  description: string;
  category: string;
  status: string;
  is_agent_ready: boolean;
  frameworks: string[];
  avg_rating: number;
  total_ratings: number;
}

interface MarketplaceViewProps {
  installedSkillNames?: string[];
  onInstalled?: () => void;
}

export function MarketplacePlaceholder({ installedSkillNames = [] }: MarketplaceViewProps) {
  const { locale, t } = useTranslation();
  const router = useRouter();
  const [skills, setSkills] = useState<MarketplaceSkill[]>([]);
  const [selected, setSelected] = useState<MarketplaceSkill | null>(null);
  const [readme, setReadme] = useState<string | null>(null);
  const [readmeLoading, setReadmeLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [dialogSkill, setDialogSkill] = useState<string | null>(null);

  const fetchSkills = useCallback(async () => {
    try {
      const lang = locale === "zh" ? "zh" : "en";
      const res = await fetch(`https://api.zerone.market/api/skills?lang=${lang}`);
      if (res.ok) {
        const data = await res.json();
        setSkills(data.data || []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    fetchSkills();
  }, [fetchSkills]);

  // Fetch readme when a skill is selected
  useEffect(() => {
    if (!selected) {
      setReadme(null);
      return;
    }
    let cancelled = false;
    const lang = locale === "zh" ? "zh" : "en";
    setReadmeLoading(true);
    setReadme(null);
    fetch(`https://api.zerone.market/api/skills/${selected.name}/readme?lang=${lang}`)
      .then((res) => (res.ok ? res.text() : null))
      .then((text) => { if (!cancelled) { setReadme(text); setReadmeLoading(false); } })
      .catch(() => { if (!cancelled) { setReadme(null); setReadmeLoading(false); } });
    return () => { cancelled = true; };
  }, [selected, locale]);

  const isDialogOpen = dialogSkill !== null;
  const isDialogUpdate = dialogSkill ? installedSkillNames.includes(dialogSkill) : false;

  const handleInstallConfirm = async () => {
    if (!dialogSkill) return;
    const prompt = !isDialogUpdate && dialogSkill === "skill-market"
      ? t("skills.installSkillMarketPrompt")
      : isDialogUpdate
        ? t("skills.updatePrompt", { name: dialogSkill })
        : t("skills.installPrompt", { name: dialogSkill });

    try {
      const model = localStorage.getItem("yione:last-model") || "";
      const providerId = localStorage.getItem("yione:last-provider-id") || "";
      const workingDir = localStorage.getItem("yione:last-working-directory") || process.env.HOME || "/";

      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ working_directory: workingDir, model, provider_id: providerId }),
      });
      if (res.ok) {
        const data = await res.json();
        const prefill = encodeURIComponent(prompt);
        window.dispatchEvent(new CustomEvent("session-created"));
        router.push(`/chat/${data.session.id}?prefill=${prefill}`);
      }
    } catch {
      // ignore
    }
  };

  const hasSkillMarket = installedSkillNames.includes("skill-market");

  const filtered = skills
    .filter((s) => s.frameworks.includes("claude"))
    .filter((s) => hasSkillMarket || s.name === "skill-market")
    .filter(
      (s) =>
        s.name.toLowerCase().includes(search.toLowerCase()) ||
        s.description.toLowerCase().includes(search.toLowerCase()) ||
        s.category.toLowerCase().includes(search.toLowerCase())
    );

  // Group by category
  const categories = new Map<string, MarketplaceSkill[]>();
  for (const skill of filtered) {
    const cat = skill.category || t("skills.other");
    if (!categories.has(cat)) categories.set(cat, []);
    categories.get(cat)!.push(skill);
  }

  const isSelectedInstalled = selected ? installedSkillNames.includes(selected.name) : false;

  return (
    <div className="flex gap-4 flex-1 min-h-0">
      {/* Left: skill list */}
      <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg overflow-hidden">
        <div className="p-2 border-b border-border">
          <div className="relative">
            <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder={t('skills.searchMarketplace')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-7 h-8 text-sm"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto min-h-0">
          <div className="p-1">
            {loading ? (
              <div className="flex items-center justify-center py-8">
                <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
              </div>
            ) : (
              Array.from(categories.entries()).map(([category, items]) => (
                <div key={category} className="mb-1">
                  <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                    {category}
                  </span>
                  {items.map((skill) => (
                    <Tooltip key={skill.name}>
                      <TooltipTrigger asChild>
                        <div
                          className={cn(
                            "flex items-center gap-2 rounded-md px-3 py-2 cursor-pointer transition-colors",
                            selected?.name === skill.name
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-accent/50"
                          )}
                          onClick={() => setSelected(skill)}
                        >
                          <Storefront size={16} className="shrink-0 text-muted-foreground" />
                          <div className="flex-1 min-w-0">
                            <span className="text-sm font-medium truncate block">{skill.name}</span>
                            <p className="text-xs text-muted-foreground truncate">
                              {skill.description}
                            </p>
                          </div>
                          {installedSkillNames.includes(skill.name) ? (
                            <Check size={14} className="shrink-0 text-status-success-foreground" />
                           ) : skill.status === "已验证" ? (
                             <Check size={14} className="shrink-0 text-status-success-foreground" />
                          ) : null}
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="right" className="max-w-sm">
                        <p className="text-xs">{skill.description}</p>
                      </TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              ))
            )}
            {!loading && filtered.length === 0 && (
              <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                <Storefront size={32} className="opacity-40" />
                <p className="text-xs">{t('skills.noSkillsFound')}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right: detail */}
      <div className="flex-1 min-w-0 border border-border rounded-lg overflow-hidden">
        {selected ? (
          <div className="flex flex-col h-full">
            <div className="flex items-center gap-3 p-4 border-b border-border">
              <h4 className="text-base font-semibold">{selected.name}</h4>
              <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
                {selected.category}
              </span>
              {selected.status === "已验证" && (
                <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-status-success-muted text-status-success-foreground">
                  Verified
                </span>
              )}
              <div className="flex-1" />
              {selected.frameworks.length > 0 && (
                <div className="flex gap-1 flex-wrap justify-end">
                  {selected.frameworks.slice(0, 5).map((fw) => (
                    <span
                      key={fw}
                      className="px-1.5 py-0.5 text-[10px] rounded bg-muted text-muted-foreground"
                    >
                      {fw}
                    </span>
                  ))}
                </div>
              )}
              <Button
                size="sm"
                variant={isSelectedInstalled ? "outline" : "default"}
                className={cn(
                  "ml-2 h-7 text-xs gap-1",
                  isSelectedInstalled && "text-status-info-foreground border-status-info-border hover:bg-status-info-muted"
                )}
                onClick={() => setDialogSkill(selected.name)}
              >
                {isSelectedInstalled ? (
                  <>
                    <ArrowsClockwise size={12} />
                    {t('skills.update')}
                  </>
                ) : (
                  <>
                    <DownloadSimple size={12} />
                    {t('skills.install')}
                  </>
                )}
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words">
              {readmeLoading ? (
                <div className="flex items-center gap-2 py-4 text-muted-foreground">
                  <SpinnerGap size={16} className="animate-spin" />
                  <span className="text-sm">{t('skills.loadingSkills')}</span>
                </div>
              ) : readme ? (
                <Streamdown
                  className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-6 [&_ol]:pl-6"
                  plugins={streamdownPlugins}
                  components={{ p: ({ children }: { children?: React.ReactNode }) => <div className="mb-4 leading-relaxed">{children}</div> }}
                >
                  {readme}
                </Streamdown>
              ) : (
                <p className="text-sm text-muted-foreground leading-relaxed">
                  {selected.description}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
            <Storefront size={48} className="opacity-20" />
            <p className="text-sm font-medium">{t('skills.noSkillSelected')}</p>
          </div>
        )}
      </div>

      <InstallSkillDialog
        open={isDialogOpen}
        onOpenChange={(open) => { if (!open) setDialogSkill(null); }}
        skillName={dialogSkill || ""}
        isUpdate={isDialogUpdate}
        onConfirm={handleInstallConfirm}
      />
    </div>
  );
}
