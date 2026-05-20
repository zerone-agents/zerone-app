"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  MagnifyingGlass,
  Storefront,
  SpinnerGap,
  Check,
  DownloadSimple,
  ArrowsClockwise,
  Lightning,
  ArrowSquareOut,
} from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import { ipcFetch } from "@/lib/ipc-fetch";
import { clearCloudSkillsCache } from "@/lib/skill-api";
import type { BackendSkillMeta } from "@/types";

interface MarketplaceViewProps {
  installedSkillNames?: string[];
  onInstalled?: () => void;
}

export function MarketplacePlaceholder({ installedSkillNames = [], onInstalled }: MarketplaceViewProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const [skills, setSkills] = useState<BackendSkillMeta[]>([]);
  const [selected, setSelected] = useState<BackendSkillMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const fetchSkills = useCallback(async () => {
    try {
      const json = (await ipcFetch("/api/v1/skills")) as {
        success: boolean;
        data?: BackendSkillMeta[];
      } | null;

      if (json?.success && Array.isArray(json.data)) {
        setSkills(json.data);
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

  const handleInstall = useCallback(async (skill: BackendSkillMeta) => {
    setInstalling(skill.name);
    setInstallError(null);
    try {
      const res = await fetch("/api/skills/install-cloud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: skill.name,
          url: skill.url,
          fileHash: skill.fileHash,
        }),
      });
      if (res.ok) {
        clearCloudSkillsCache();
        onInstalled?.();
      } else {
        const data = await res.json();
        setInstallError(data.error || t("skills.installFailed"));
      }
    } catch {
      setInstallError(t("skills.installFailed"));
    } finally {
      setInstalling(null);
    }
  }, [onInstalled, t]);

  const filtered = skills.filter(
    (s) =>
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.description.toLowerCase().includes(search.toLowerCase())
  );

  const expertSkills = filtered.filter((s) => s.type === "expert");
  const communitySkills = filtered.filter((s) => s.type !== "expert");

  const renderSkillEntry = (
    skill: BackendSkillMeta,
    icon: React.ReactNode,
  ) => {
    const isInstalled = installedSkillNames.includes(skill.name);
    const isInstalling = installing === skill.name;

    return (
      <Tooltip key={skill.name}>
        <TooltipTrigger asChild>
          <div
            className={cn(
              "flex items-center gap-2 rounded-md px-3 py-2 cursor-pointer transition-colors",
              selected?.name === skill.name
                ? "bg-accent text-accent-foreground"
                : "hover:bg-accent/50"
            )}
            onClick={() => {
              setSelected(skill);
              setInstallError(null);
            }}
          >
            {icon}
            <div className="flex-1 min-w-0">
              <span className="text-sm font-medium truncate block">{skill.title || skill.name}</span>
              <p className="text-xs text-muted-foreground truncate">
                {skill.description}
              </p>
            </div>
            {isInstalled && (
              <Check size={14} className="shrink-0 text-status-success-foreground" />
            )}
            {isInstalling && (
              <SpinnerGap size={14} className="shrink-0 animate-spin text-muted-foreground" />
            )}
          </div>
        </TooltipTrigger>
        <TooltipContent side="right" className="max-w-sm">
          <p className="text-xs">{skill.description}</p>
        </TooltipContent>
      </Tooltip>
    );
  };

  const isSelectedInstalled = selected ? installedSkillNames.includes(selected.name) : false;
  const isExpertSelected = selected?.type === "expert";

  return (
    <div className="flex gap-4 flex-1 min-h-0">
      <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg overflow-hidden">
        <div className="p-2 border-b border-border">
          <div className="relative">
            <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder={t("skills.searchMarketplace")}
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
              <>
                {expertSkills.length > 0 && (
                  <div className="mb-1">
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      {t("skills.expertSkills")} ({expertSkills.length})
                    </span>
                    {expertSkills.map((skill) =>
                      renderSkillEntry(
                        skill,
                        <Lightning size={16} className="shrink-0 text-status-warning-foreground" />,
                      )
                    )}
                  </div>
                )}
                {communitySkills.length > 0 && (
                  <div className="mb-1">
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      {t("skills.communitySkills")} ({communitySkills.length})
                    </span>
                    {communitySkills.map((skill) =>
                      renderSkillEntry(
                        skill,
                        <Storefront size={16} className="shrink-0 text-muted-foreground" />,
                      )
                    )}
                  </div>
                )}
              </>
            )}
            {!loading && filtered.length === 0 && (
              <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                <Storefront size={32} className="opacity-40" />
                <p className="text-xs">{t("skills.noSkillsFound")}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 min-w-0 border border-border rounded-lg overflow-hidden">
        {selected ? (
          <div className="flex flex-col h-full">
            <div className="flex items-center gap-3 p-4 border-b border-border">
              <h4 className="text-base font-semibold">{selected.title || selected.name}</h4>
              <span className={cn(
                "px-2 py-0.5 text-[10px] font-medium rounded-full",
                isExpertSelected
                  ? "bg-status-warning-muted text-status-warning-foreground"
                  : "bg-muted text-muted-foreground"
              )}>
                {isExpertSelected ? t("skills.expert") : t("skills.community")}
              </span>
              <div className="flex-1" />
              {isExpertSelected ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-2 h-7 text-xs gap-1"
                  onClick={() => router.push("/agents")}
                >
                  <ArrowSquareOut size={12} />
                  {t("skills.goToAgents")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant={isSelectedInstalled ? "outline" : "default"}
                  className={cn(
                    "ml-2 h-7 text-xs gap-1",
                    isSelectedInstalled && "text-status-info-foreground border-status-info-border hover:bg-status-info-muted"
                  )}
                  disabled={installing === selected.name}
                  onClick={() => handleInstall(selected)}
                >
                  {installing === selected.name ? (
                    <>
                      <SpinnerGap size={12} className="animate-spin" />
                      {t("skills.installing")}
                    </>
                  ) : isSelectedInstalled ? (
                    <>
                      <ArrowsClockwise size={12} />
                      {t("skills.update")}
                    </>
                  ) : (
                    <>
                      <DownloadSimple size={12} />
                      {t("skills.install")}
                    </>
                  )}
                </Button>
              )}
            </div>

            {installError && (
              <div className="px-4 py-2 border-b border-border bg-status-error-muted text-status-error-foreground text-xs">
                {installError}
              </div>
            )}

            <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words text-sm">
              {isExpertSelected ? (
                <div className="flex flex-col gap-4">
                  <div className="rounded-md bg-muted p-4">
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {t("skills.expertSkillHint")}
                    </p>
                  </div>
                  {selected.description && (
                    <div>
                      <h5 className="text-sm font-medium mb-2">{t("skills.description")}</h5>
                      <p className="text-sm text-muted-foreground leading-relaxed">
                        {selected.description}
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  {selected.description && (
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {selected.description}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
            <Storefront size={48} className="opacity-20" />
            <p className="text-sm font-medium">{t("skills.noSkillSelected")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
