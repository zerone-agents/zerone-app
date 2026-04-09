"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { SpinnerGap, CaretDown, CaretUp } from "@/components/ui/icon";
import type { ApiProvider } from "@/types";
import { useTranslation } from "@/hooks/useTranslation";

interface ProviderFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  provider?: ApiProvider | null;
  onSave: (data: Record<string, unknown>) => Promise<void>;
  initialPreset?: { name: string; base_url: string; protocol?: string } | null;
}

export function ProviderForm({
  open,
  onOpenChange,
  mode,
  provider,
  onSave,
  initialPreset,
}: ProviderFormProps) {
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [envOverridesJson, setEnvOverridesJson] = useState("{}");
  const [notes, setNotes] = useState("");
  const [headersJson, setHeadersJson] = useState("{}");
  const [roleModelsJson, setRoleModelsJson] = useState("{}");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);

    if (mode === "edit" && provider) {
      setName(provider.name);
      setBaseUrl(provider.base_url || "");
      setApiKey(provider.api_key || "");
      setEnvOverridesJson(provider.env_overrides_json || "{}");
      setHeadersJson(provider.headers_json || "{}");
      setRoleModelsJson(provider.role_models_json || "{}");
      setNotes(provider.notes || "");
      try {
        const parsed = JSON.parse(provider.env_overrides_json || "{}");
        const hasHeaders = provider.headers_json && provider.headers_json !== "{}";
        const hasEnvOverrides = provider.env_overrides_json && provider.env_overrides_json !== "{}";
        const hasRoleModels = provider.role_models_json && provider.role_models_json !== "{}";
        setShowAdvanced(Object.keys(parsed).length > 0 || !!hasHeaders || !!hasEnvOverrides || !!hasRoleModels);
      } catch {
        setShowAdvanced(true);
      }
    } else if (initialPreset) {
      setName(initialPreset.name);
      setBaseUrl(initialPreset.base_url);
      setApiKey("");
      setEnvOverridesJson("{}");
      setNotes("");
      setShowAdvanced(false);
    } else {
      setName("");
      setBaseUrl("");
      setApiKey("");
      setEnvOverridesJson("{}");
      setHeadersJson("{}");
      setRoleModelsJson("{}");
      setNotes("");
      setShowAdvanced(false);
    }
  }, [open, mode, provider, initialPreset]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Name is required");
      return;
    }

    for (const [label, val] of [
      ["Extra environment variables", envOverridesJson],
      ["Headers", headersJson],
      ["Role models", roleModelsJson],
    ] as const) {
      if (val && val.trim()) {
        try { JSON.parse(val); } catch {
          setError(`${label} must be valid JSON`);
          return;
        }
      }
    }

    setSaving(true);
    setError(null);
    try {
      const protocol = initialPreset?.protocol || provider?.protocol || "anthropic";
      await onSave({
        name: name.trim(),
        protocol,
        base_url: baseUrl.trim(),
        api_key: apiKey,
        env_overrides_json: envOverridesJson.trim() || "{}",
        headers_json: headersJson.trim() || "{}",
        role_models_json: roleModelsJson.trim() || "{}",
        notes: notes.trim(),
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save provider");
    } finally {
      setSaving(false);
    }
  };

  const isMaskedKey = mode === "edit" && apiKey?.startsWith("***");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[28rem] overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            {mode === "edit" ? t('provider.editProvider') : t('provider.addProvider')}
          </DialogTitle>
          <DialogDescription>
            {mode === "edit"
              ? "Update the API provider configuration."
              : "Configure a new API provider for Claude Code."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 min-w-0">
          <div className="space-y-2">
            <Label htmlFor="provider-name" className="text-xs text-muted-foreground">
              {t('provider.name')}
            </Label>
            <Input
              id="provider-name"
              placeholder="My API Provider"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="text-sm"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-base-url" className="text-xs text-muted-foreground">
              {t('provider.baseUrl')}
            </Label>
            <Input
              id="provider-base-url"
              placeholder="https://api.anthropic.com"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="font-mono text-sm"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-api-key" className="text-xs text-muted-foreground">
              {t('provider.apiKey')}
            </Label>
            <Input
              id="provider-api-key"
              type="password"
              placeholder={isMaskedKey ? "Leave empty to keep current key" : "sk-ant-..."}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="font-mono text-sm"
            />
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5 text-xs text-muted-foreground hover:text-foreground px-0 h-auto"
            onClick={() => setShowAdvanced(!showAdvanced)}
          >
            {showAdvanced ? <CaretUp size={12} /> : <CaretDown size={12} />}
            {t('provider.advancedOptions')}
          </Button>

          {showAdvanced && (
            <div className="space-y-4 border-t border-border/50 pt-4">
              <div className="space-y-2">
                <Label htmlFor="provider-env-overrides" className="text-xs text-muted-foreground">
                  {t('provider.extraEnvVars')} (JSON)
                </Label>
                <Textarea
                  id="provider-env-overrides"
                  placeholder='{"KEY": "value"}'
                  value={envOverridesJson}
                  onChange={(e) => setEnvOverridesJson(e.target.value)}
                  className="font-mono text-sm min-h-[80px]"
                  rows={3}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="provider-headers-json" className="text-xs text-muted-foreground">
                  Headers (JSON)
                </Label>
                <Textarea
                  id="provider-headers-json"
                  placeholder='{"X-Custom-Header": "value"}'
                  value={headersJson}
                  onChange={(e) => setHeadersJson(e.target.value)}
                  className="font-mono text-sm min-h-[60px]"
                  rows={2}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="provider-role-models" className="text-xs text-muted-foreground">
                  Role Models (JSON)
                </Label>
                <Textarea
                  id="provider-role-models"
                  placeholder='{"default": "sonnet", "reasoning": "opus", "small": "haiku"}'
                  value={roleModelsJson}
                  onChange={(e) => setRoleModelsJson(e.target.value)}
                  className="font-mono text-sm min-h-[60px]"
                  rows={2}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="provider-notes" className="text-xs text-muted-foreground">
                  {t('provider.notes')}
                </Label>
                <Textarea
                  id="provider-notes"
                  placeholder={t('provider.notesPlaceholder')}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="text-sm"
                  rows={2}
                />
              </div>
            </div>
          )}

          {error && (
            <p className="text-sm text-destructive">{error}</p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving} className="gap-2">
              {saving && (
                <SpinnerGap size={16} className="animate-spin" />
              )}
              {saving ? t('provider.saving') : mode === "edit" ? t('provider.update') : t('provider.addProvider')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}