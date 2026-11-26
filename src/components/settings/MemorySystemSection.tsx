"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { StatusBanner } from "@/components/patterns/StatusBanner";
import { useTranslation } from "@/hooks/useTranslation";
import { DREAMING_TASK_DEFAULT, SUMMARY_TASK_DEFAULT } from "@/lib/memory/task-defaults";
import type { MemorySettings } from "@/lib/memory/settings";
import type { ProviderModelGroup } from "@/types";

const prompts = [
  { name: "dreamingPrompt", label: "settings.memoryDreaming", fallback: DREAMING_TASK_DEFAULT },
  { name: "summaryPrompt", label: "settings.memorySummary", fallback: SUMMARY_TASK_DEFAULT },
] as const;

export function MemorySystemSection() {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<MemorySettings | null>(null);
  const [groups, setGroups] = useState<ProviderModelGroup[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const [settings, models] = await Promise.all(
        ["/api/settings/memory", "/api/providers/models"].map(async (url) => {
          const response = await fetch(url, { signal: controller.signal });
          if (!response.ok) throw new Error();
          return response.json();
        }),
      );
      if (!controller.signal.aborted) {
        setDraft(settings.settings);
        setGroups(models.groups);
      }
    }
    void load().catch(() => { if (!controller.signal.aborted) setError("load"); });
    return () => controller.abort();
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/memory", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!response.ok) throw new Error();
      setDraft((await response.json()).settings);
    } catch {
      setError("save");
    } finally {
      setSaving(false);
    }
  }

  const selected = draft?.model;
  const choices = new Map(groups.flatMap((group) => group.models.map((model) => {
    const value = { providerId: group.provider_id, modelId: model.value };
    return [JSON.stringify(value), { value, label: `${group.provider_name} · ${model.label}` }] as const;
  })));
  const selection = selected ? JSON.stringify(selected) : "";
  return (
    <SettingsCard title={t("settings.memorySystem")} description={t("settings.memorySystemDesc")}>
      {error && <StatusBanner variant="error">{t(error === "load" ? "settings.memoryLoadError" : "settings.memorySaveError")}</StatusBanner>}
      {!draft && !error && <p>{t("common.loading")}</p>}
      {draft && (
        <fieldset disabled={saving} className="space-y-4">
          <div className="space-y-2 text-sm">
            <label htmlFor="memory-model">{t("settings.memoryModel")}</label>
            <Select value={selection || "default"} disabled={saving}
              onValueChange={(value) => setDraft({ ...draft, model: choices.get(value)?.value ?? null })}>
              <SelectTrigger id="memory-model" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t("settings.memoryModelDefault")}</SelectItem>
                {selected && !choices.has(selection) && <SelectItem value={selection}>{selected.modelId} ({t("settings.memoryModelUnavailable")})</SelectItem>}
                {[...choices].map(([key, choice]) => <SelectItem key={key} value={key}>{choice.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {prompts.map(({ name, label, fallback }) => (
            <div key={name}>
              <div className="flex items-center justify-between">
                <label htmlFor={name} className="text-sm">{t(label)}</label>
                <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, [name]: "" })}>{t("settings.memoryReset")}</Button>
              </div>
              <Textarea id={name} className="h-[10rem] min-h-[10rem] field-sizing-fixed resize-y overflow-auto"
                placeholder={fallback} value={draft[name]} onChange={(event) => setDraft({ ...draft, [name]: event.target.value })} />
            </div>
          ))}
          <Button size="sm" onClick={() => void save()}>{t(saving ? "settings.personalizationSaving" : "common.save")}</Button>
        </fieldset>
      )}
    </SettingsCard>
  );
}
