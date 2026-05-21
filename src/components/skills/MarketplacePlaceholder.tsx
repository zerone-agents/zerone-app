"use client";

import { useState, useEffect, useCallback } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  MagnifyingGlass,
  Storefront,
  SpinnerGap,
  DownloadSimple,
  ArrowsClockwise,
  Check,
} from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import { ipcFetch } from "@/lib/ipc-fetch";
import { clearCloudSkillsCache, resolveLocalizedField } from "@/lib/skill-api";
import type { BackendSkillMeta } from "@/types";

interface MarketplaceViewProps {
  installedSkillNames?: string[];
  onInstalled?: () => void;
}

export function MarketplacePlaceholder({ installedSkillNames = [], onInstalled }: MarketplaceViewProps) {
  const { t, locale } = useTranslation();
  const [skills, setSkills] = useState<BackendSkillMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [localHashes, setLocalHashes] = useState<Record<string, string | null>>({});

  const r = useCallback(
    (zh: string, en: string) => resolveLocalizedField(zh, en, locale),
    [locale]
  );

  const fetchSkills = useCallback(async () => {
    try {
      const json = (await ipcFetch("/api/v1/skills")) as {
        success: boolean;
        data?: BackendSkillMeta[];
      } | null;

      if (json?.success && Array.isArray(json.data)) {
        setSkills(json.data);

        const hashes: Record<string, string | null> = {};
        for (const skill of json.data) {
          if (installedSkillNames.includes(skill.name)) {
            try {
              const res = await fetch(`/api/skills/read-hash?name=${encodeURIComponent(skill.name)}`);
              if (res.ok) {
                const data = await res.json() as { hash: string | null };
                hashes[skill.name] = data.hash;
              }
            } catch {
              hashes[skill.name] = null;
            }
          }
        }
        setLocalHashes(hashes);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [installedSkillNames]);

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
        setLocalHashes((prev) => ({ ...prev, [skill.name]: skill.fileHash }));

        try {
          await fetch('/api/agents/add-skill-default', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ skillName: skill.name }),
          });
        } catch {
          // Non-critical: skill files installed but auto-enable failed
        }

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
      r(s.title, s.titleEn).toLowerCase().includes(search.toLowerCase()) ||
      r(s.description, s.descriptionEn).toLowerCase().includes(search.toLowerCase())
  );

  const communitySkills = filtered.filter((s) => s.type !== "expert");

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-4">
      <div className="shrink-0">
        <div className="relative max-w-sm">
          <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t("skills.searchMarketplace")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-7 h-8 text-sm"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto min-h-0 pr-4">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        ) : communitySkills.length > 0 ? (
          <div className="grid grid-cols-3 gap-4">
            {communitySkills.map((skill) => {
              const isInstalled = installedSkillNames.includes(skill.name);
              const isInstallingThis = installing === skill.name;
              const needsUpdate = isInstalled && localHashes[skill.name] !== skill.fileHash;
              const isUpToDate = isInstalled && localHashes[skill.name] === skill.fileHash;
              const displayName = r(skill.title, skill.titleEn) || skill.name;
              const displayDesc = r(skill.description, skill.descriptionEn);

              return (
                <div
                  key={skill.name}
                  className="border border-border rounded-lg p-4 bg-card hover:border-border/80 transition-colors flex flex-col"
                >
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-sm font-semibold text-muted-foreground shrink-0">
                      {displayName[0].toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="text-sm font-medium truncate">{displayName}</h3>
                    </div>
                  </div>

                  <p className="text-xs text-muted-foreground mb-4 line-clamp-2 leading-relaxed">
                    {displayDesc}
                  </p>

                  <div className="flex items-center justify-between pt-3 border-t border-border">
                    <span className="text-[10px] text-muted-foreground">
                      {skill.updatedAt
                        ? new Date(skill.updatedAt).toLocaleDateString(
                            locale === "zh" ? "zh-CN" : "en-US",
                            { year: "numeric", month: "short", day: "numeric" }
                          )
                        : ""}
                    </span>
                    {isUpToDate ? (
                      <span className="inline-flex items-center gap-1 text-xs text-status-success-foreground">
                        <Check size={12} />
                        {t("skills.installed")}
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant={needsUpdate ? "outline" : "default"}
                        className={cn(
                          "h-7 text-xs gap-1",
                          needsUpdate &&
                            "text-status-info-foreground border-status-info-border hover:bg-status-info-muted"
                        )}
                        disabled={isInstallingThis}
                        onClick={() => handleInstall(skill)}
                      >
                        {isInstallingThis ? (
                          <>
                            <SpinnerGap size={12} className="animate-spin" />
                            {t("skills.installing")}
                          </>
                        ) : needsUpdate ? (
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
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
            <Storefront size={32} className="opacity-40" />
            <p className="text-xs">{t("skills.noSkillsFound")}</p>
          </div>
        )}
      </div>

      {installError && (
        <div className="px-4 py-2 border border-border rounded-md bg-status-error-muted text-status-error-foreground text-xs shrink-0">
          {installError}
        </div>
      )}
    </div>
  );
}
