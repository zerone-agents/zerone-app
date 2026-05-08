"use client";

import { useState, useEffect, useCallback } from "react";
import { Streamdown } from "streamdown";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CaretDown, SpinnerGap } from "@/components/ui/icon";
import { cjk } from "@streamdown/cjk";
import { extractFrontmatter, FrontmatterTable } from "@/lib/frontmatter-render";
import { safeRehypePlugins, SafeLink, NoDownloadImg } from "@/lib/streamdown-helpers";
import { safeCode } from "@/lib/streamdown-code";
import { cn } from "@/lib/utils";

const streamdownPlugins = { cjk, code: safeCode };

interface VersionEntry {
  file_name: string;
  version: string;
}

export interface SkillPreviewItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "yione" | "project";
  filePath: string;
}

interface SkillPreviewProps {
  skill: SkillPreviewItem;
  onVersionChanged?: () => void;
}

export function SkillPreview({ skill, onVersionChanged }: SkillPreviewProps) {
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);

  const isYione = skill.source === "yione";

  const fetchVersions = useCallback(async () => {
    if (!isYione) return;
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skill.name)}/versions`);
      if (res.ok) {
        const data = await res.json();
        setVersions(data.versions || []);
        setCurrentVersion(data.currentVersion);
        setHasUpdate(data.hasUpdate || false);
      }
    } catch {
      // ignore
    } finally {
      //
    }
  }, [skill.name, isYione]);

  useEffect(() => {
    fetchVersions();
  }, [fetchVersions]);

  const installVersion = async (version: string) => {
    setInstalling(version);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skill.name)}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      if (res.ok) {
        setCurrentVersion(version);
        setHasUpdate(false);
        fetchVersions();
        onVersionChanged?.();
      }
    } catch {
      // ignore
    } finally {
      setInstalling(null);
    }
  };

  const renderedContent = skill.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const titleMatch = renderedContent.match(/^#\s+(.+)/);
  const title = titleMatch ? titleMatch[1].trim() : null;
  const bodyContent = titleMatch
    ? renderedContent.replace(/^#\s+.+\n?/, "")
    : renderedContent;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">{title || `/${skill.name}`}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {skill.source === "global" ? "Global" : skill.source === "yione" ? "YiOne" : "Project"}
        </span>
        <div className="flex-1" />

        {isYione && versions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={!!installing}
                className={cn(
                  "h-auto py-1 px-2.5 text-xs gap-1 rounded-full font-medium",
                  hasUpdate
                    ? "bg-status-success/10 text-status-success-foreground border-status-success/30 hover:bg-status-success/20"
                    : "text-muted-foreground"
                )}
              >
                {installing ? (
                  <>
                    <SpinnerGap size={12} className="animate-spin" />
                    <span>{installing}</span>
                  </>
                ) : (
                  <>
                    <span>v&thinsp;{currentVersion || versions[0]?.version}</span>
                    <CaretDown size={10} />
                  </>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[160px]">
              {versions.map((v) => (
                <DropdownMenuItem
                  key={v.version}
                  onClick={() => installVersion(v.version)}
                  disabled={!!installing}
                  className={cn(
                    "text-xs cursor-pointer",
                    v.version === currentVersion && "font-semibold"
                  )}
                >
                  <span className="flex-1">v{v.version}</span>
                  {v.version === currentVersion && (
                    <span className="text-[10px] text-muted-foreground">当前</span>
                  )}
                  {v.version !== currentVersion && v.version === versions[0]?.version && (
                    <span className="text-[10px] text-status-success-foreground">最新</span>
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 overflow-x-hidden break-words text-sm">
        {(() => {
          const fm = extractFrontmatter(bodyContent);
          return (
            <>
              {fm && <FrontmatterTable pairs={fm.pairs} />}
              <Streamdown
                className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-3 [&_ol]:pl-3"
                plugins={streamdownPlugins}
                rehypePlugins={[...safeRehypePlugins]}
                components={{ a: SafeLink, img: NoDownloadImg }}
              >
                {fm ? fm.body : bodyContent}
              </Streamdown>
            </>
          );
        })()}
      </div>
    </div>
  );
}
