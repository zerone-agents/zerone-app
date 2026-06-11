"use client";

import { useState, useEffect } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Eye, PencilSimple, SpinnerGap } from "@/components/ui/icon";
import { MarkdownContent } from "@/components/ui/markdown-content";
import { EditView } from "@/components/layout/panels/EditView";
import { useTheme } from "@/components/layout/ThemeProvider";
import { useMemory } from "@/hooks/useAgentMemory";
import { useTranslation } from "@/hooks/useTranslation";
import { MemoryFootprints } from "./MemoryFootprints";

export function MemoryPageContent() {
  const { t } = useTranslation();
  const { data, loading, saving, error, loadMemory, saveMemory } = useMemory();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const [activeTab, setActiveTab] = useState<"memory" | "user" | "footprints">("memory");
  const [editing, setEditing] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    void loadMemory();
  }, [loadMemory]);

  const draftMemory = dirtyKeys.has("memory")
    ? (overrides["memory"] ?? "")
    : (data?.memory ?? "");
  const draftUser = dirtyKeys.has("user")
    ? (overrides["user"] ?? "")
    : (data?.user ?? "");
  const currentDirty = dirtyKeys.has(activeTab);

  const handleDraftChange = (value: string) => {
    setOverrides((prev) => ({ ...prev, [activeTab]: value }));
    setDirtyKeys((prev) => new Set(prev).add(activeTab));
  };

  const handleSave = async () => {
    if (dirtyKeys.has("memory")) {
      await saveMemory("memory", overrides["memory"] ?? "");
      setDirtyKeys((prev) => {
        const n = new Set(prev);
        n.delete("memory");
        return n;
      });
    }
    if (dirtyKeys.has("user")) {
      await saveMemory("user", overrides["user"] ?? "");
      setDirtyKeys((prev) => {
        const n = new Set(prev);
        n.delete("user");
        return n;
      });
    }
    setEditing(false);
  };

  const handleTabChange = (tab: string) => {
    setActiveTab(tab as "memory" | "user" | "footprints");
    setEditing(false);
  };

  return (
    <div className="flex flex-col h-full gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("memory.title")}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("memory.subtitle")}
        </p>
      </div>

      {loading && (
        <div className="flex items-center justify-center py-12">
          <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
        </div>
      )}

      {!loading && (
        <Tabs
          value={activeTab}
          onValueChange={handleTabChange}
          className="flex flex-col flex-1 min-h-0"
        >
          <div className="flex items-center justify-between">
            <TabsList>
              <TabsTrigger value="memory">
                {t("memory.tab.global")}
              </TabsTrigger>
              <TabsTrigger value="user">
                {t("memory.tab.user")}
              </TabsTrigger>
              <TabsTrigger value="footprints">
                {t("memory.tab.footprints")}
              </TabsTrigger>
            </TabsList>

            {activeTab !== "footprints" && (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditing(!editing)}
                >
                  {editing ? (
                    <>
                      <Eye size={16} />
                      <span className="ml-1 text-xs">{t("memory.preview")}</span>
                    </>
                  ) : (
                    <>
                      <PencilSimple size={16} />
                      <span className="ml-1 text-xs">{t("memory.edit")}</span>
                    </>
                  )}
                </Button>
                {editing && (
                  <Button
                    size="sm"
                    disabled={!currentDirty || saving}
                    onClick={() => void handleSave()}
                  >
                    {saving ? t("memory.saving") : t("memory.save")}
                  </Button>
                )}
              </div>
            )}
          </div>

          <TabsContent value="memory" className="mt-3 flex-1 min-h-0">
            {editing ? (
              <div className="h-full rounded-md border overflow-hidden">
                <EditView
                  content={draftMemory}
                  language="markdown"
                  isDark={isDark}
                  onChange={handleDraftChange}
                  onSave={() => void handleSave()}
                />
              </div>
            ) : (
              <div className="rounded-md border bg-muted/50 px-4 py-3 h-full overflow-auto">
                {draftMemory.trim() ? (
                  <MarkdownContent variant="simple">
                    {draftMemory}
                  </MarkdownContent>
                ) : (
                  <p className="text-sm text-muted-foreground italic">
                    {t("memory.empty")}
                  </p>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="user" className="mt-3 flex-1 min-h-0">
            {editing ? (
              <div className="h-full rounded-md border overflow-hidden">
                <EditView
                  content={draftUser}
                  language="markdown"
                  isDark={isDark}
                  onChange={handleDraftChange}
                  onSave={() => void handleSave()}
                />
              </div>
            ) : (
              <div className="rounded-md border bg-muted/50 px-4 py-3 h-full overflow-auto">
                {draftUser.trim() ? (
                  <MarkdownContent variant="simple">
                    {draftUser}
                  </MarkdownContent>
                ) : (
                  <p className="text-sm text-muted-foreground italic">
                    {t("memory.empty")}
                  </p>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="footprints" className="mt-3 flex-1 min-h-0">
            <MemoryFootprints />
          </TabsContent>

          {error && (
            <div className="text-xs text-destructive mt-2">{error}</div>
          )}
        </Tabs>
      )}
    </div>
  );
}
