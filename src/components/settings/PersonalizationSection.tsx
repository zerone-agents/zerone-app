"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { MarkdownContent } from "@/components/ui/markdown-content";
import { SpinnerGap } from "@/components/ui/icon";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { StatusBanner } from "@/components/patterns/StatusBanner";
import { EditView } from "@/components/layout/panels/EditView";
import { useTheme } from "@/components/layout/ThemeProvider";
import { useTranslation } from "@/hooks/useTranslation";
import { MemorySystemSection } from "./MemorySystemSection";

interface PersonalizationResponse {
  content?: string;
  path?: string;
}

export function PersonalizationSection() {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [filePath, setFilePath] = useState("~/.agents/AGENTS.md");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("preview");
  const isDirty = content !== savedContent;

  const loadContent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/personalization");
      const data = await response.json() as PersonalizationResponse;
      if (!response.ok) throw new Error(t("settings.personalizationLoadError"));
      const nextContent = data.content || "";
      setContent(nextContent);
      setSavedContent(nextContent);
      if (data.path) setFilePath(data.path);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t("settings.personalizationLoadError"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadContent();
  }, [loadContent]);

  async function saveContent() {
    if (!isDirty) return;

    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/personalization", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!response.ok) {
        throw new Error(response.status === 413
          ? t("settings.personalizationSizeError")
          : t("settings.personalizationSaveError"));
      }
      setSavedContent(content);
      setMode("preview");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t("settings.personalizationSaveError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <SettingsCard
        title={t("settings.personalization")}
        description={t("settings.personalizationDesc")}
      >
        <div className="flex items-center justify-between gap-4 border-b border-border/30 pb-4">
          <code className="truncate text-xs text-muted-foreground">{filePath}</code>
          {mode === "preview" ? (
            <Button size="sm" variant="outline" onClick={() => setMode("edit")} disabled={loading}>
              {t("settings.personalizationEdit")}
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setContent(savedContent);
                  setError(null);
                  setMode("preview");
                }}
                disabled={saving}
              >
                {t("settings.cancel")}
              </Button>
              <Button size="sm" onClick={() => void saveContent()} disabled={saving || !isDirty}>
                {saving && <SpinnerGap size={14} className="mr-2 animate-spin" />}
                {saving ? t("settings.personalizationSaving") : t("settings.personalizationSave")}
              </Button>
            </div>
          )}
        </div>

        {error && <StatusBanner variant="error">{error}</StatusBanner>}

        {loading ? (
          <div className="flex h-[20rem] items-center justify-center">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="h-[20rem] min-h-[20rem] resize-y overflow-hidden rounded-md border border-border/50 pb-4">
            {mode === "edit" ? (
              <EditView
                key={resolvedTheme}
                content={content}
                language="markdown"
                isDark={resolvedTheme === "dark"}
                onChange={setContent}
                onSave={saveContent}
              />
            ) : (
            <div className="h-full overflow-auto p-4">
              {content.trim() ? (
                <MarkdownContent variant="full" animated={false}>{content}</MarkdownContent>
              ) : (
                <p className="text-sm text-muted-foreground">{t("settings.personalizationEmpty")}</p>
              )}
            </div>
            )}
          </div>
        )}
      </SettingsCard>
      <MemorySystemSection />
    </div>
  );
}
