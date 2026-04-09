"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { SpinnerGap, CaretDown, CaretUp } from "@/components/ui/icon";
import { ProviderIcon } from "./provider-icons";
import type { VendorPreset, AuthStyle } from "@/lib/provider-catalog";
import { VENDOR_PRESETS, getPreset } from "@/lib/provider-catalog";
import type { ApiProvider } from "@/types";
import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";

function inferAuthStyleFromUrl(url: string): "api_key" | "auth_token" | null {
  if (!url) return null;
  const urlLower = url.toLowerCase();
  for (const p of VENDOR_PRESETS) {
    if (!p.baseUrl) continue;
    try {
      const presetHost = new URL(p.baseUrl).hostname;
      if (urlLower.includes(presetHost)) {
        if (p.authStyle === "auth_token") return "auth_token";
        return "api_key";
      }
    } catch { /* skip invalid URLs */ }
  }
  return null;
}

interface PresetConnectDialogProps {
  preset: VendorPreset | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
  editProvider?: ApiProvider | null;
}

export function PresetConnectDialog({
  preset,
  open,
  onOpenChange,
  onSave,
  editProvider,
}: PresetConnectDialogProps) {
  const isEdit = !!editProvider;
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [name, setName] = useState("");
  const [envOverrides, setEnvOverrides] = useState("{}");
  const [modelName, setModelName] = useState("");
  const [authStyle, setAuthStyle] = useState<AuthStyle>("api_key");
  const [initialAuthStyle, setInitialAuthStyle] = useState<AuthStyle>("api_key");
  const [headersJson, setHeadersJson] = useState("{}");
  const [envOverridesJson, setEnvOverridesJson] = useState("");
  const [notes, setNotes] = useState("");
  const [mapSonnet, setMapSonnet] = useState("");
  const [mapOpus, setMapOpus] = useState("");
  const [mapHaiku, setMapHaiku] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { t } = useTranslation();
  const isZh = t('nav.chats') === '对话';
  const isBuiltinProvider = isEdit && editProvider?.is_builtin === 1;

  useEffect(() => {
    if (!open || !preset) return;
    setError(null);
    setSaving(false);

    if (isEdit && editProvider) {
      setName(editProvider.name);
      setBaseUrl(editProvider.base_url || "");
      setApiKey(editProvider.api_key || "");
      setEnvOverrides(JSON.stringify(preset.defaultEnvOverrides));
      try {
        const env = JSON.parse(editProvider.env_overrides_json || "{}");
        const detected = "ANTHROPIC_AUTH_TOKEN" in env ? "auth_token" as const : "api_key" as const;
        setAuthStyle(detected);
        setInitialAuthStyle(detected);
      } catch {
        setAuthStyle("api_key");
        setInitialAuthStyle("api_key");
      }
      setHeadersJson(editProvider.headers_json || "{}");
      setEnvOverridesJson(editProvider.env_overrides_json || "");
      setNotes(editProvider.notes || "");
      try {
        const rm = JSON.parse(editProvider.role_models_json || "{}");
        setModelName(rm.default || "");
        setMapSonnet(rm.sonnet || "");
        setMapOpus(rm.opus || "");
        setMapHaiku(rm.haiku || "");
      } catch {
        setModelName("");
        setMapSonnet("");
        setMapOpus("");
        setMapHaiku("");
      }
      const hasModelMapping = (() => {
        try {
          const rm = JSON.parse(editProvider.role_models_json || "{}");
          return !!(rm.sonnet || rm.opus || rm.haiku);
        } catch { return false; }
      })();
      const hasExtraEnvBeyondAuth = (() => {
        try {
          const env = JSON.parse(editProvider.env_overrides_json || "{}");
          const meaningful = Object.keys(env).filter(k =>
            k !== "ANTHROPIC_API_KEY" && k !== "ANTHROPIC_AUTH_TOKEN" && k !== "GEMINI_API_KEY"
          );
          return meaningful.length > 0;
        } catch { return false; }
      })();
      const hasHeaders = editProvider.headers_json && editProvider.headers_json !== "{}";
      const hasEnvOverrides = !!editProvider.env_overrides_json;
      const hasNotes = !!editProvider.notes;
      setShowAdvanced(hasModelMapping || hasExtraEnvBeyondAuth || !!hasHeaders || hasEnvOverrides || hasNotes);
    } else {
      setApiKey("");
      setBaseUrl(preset.baseUrl);
      setName(preset.name);
      setEnvOverrides(JSON.stringify(preset.defaultEnvOverrides));
      setModelName("");
      setAuthStyle(preset.authStyle === "auth_token" ? "auth_token" : "api_key");
      setInitialAuthStyle(preset.authStyle === "auth_token" ? "auth_token" : "api_key");
      setMapSonnet("");
      setMapOpus("");
      setMapHaiku("");
      setHeadersJson("{}");
      setEnvOverridesJson("");
      setNotes("");
      setShowAdvanced(false);
    }
  }, [open, preset, isEdit, editProvider]);

  if (!preset) return null;

  const hasField = (key: string) => preset.fields.some(f => f.key === key);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isEdit && authStyle !== initialAuthStyle && (!apiKey || apiKey.startsWith("***"))) {
      setError(isZh
        ? '切换认证方式后需要重新输入密钥'
        : 'Please re-enter the key after changing auth style');
      return;
    }

    let finalEnvOverrides = envOverrides;
    if (preset.key === "anthropic-thirdparty") {
      try {
        const parsed = JSON.parse(envOverrides || "{}");
        delete parsed["ANTHROPIC_API_KEY"];
        delete parsed["ANTHROPIC_AUTH_TOKEN"];
        if (authStyle === "auth_token") {
          parsed["ANTHROPIC_AUTH_TOKEN"] = apiKey || "";
        } else {
          parsed["ANTHROPIC_API_KEY"] = apiKey || "";
        }
        finalEnvOverrides = JSON.stringify(parsed);
      } catch {
        finalEnvOverrides = authStyle === "auth_token"
          ? '{"ANTHROPIC_AUTH_TOKEN":""}'
          : '{"ANTHROPIC_API_KEY":""}';
      }
    } else if (preset.authStyle === "env_only") {
      finalEnvOverrides = envOverrides;
    } else if (preset.authStyle === "auth_token") {
      try {
        const parsed = JSON.parse(envOverrides || "{}");
        parsed["ANTHROPIC_AUTH_TOKEN"] = apiKey || "";
        finalEnvOverrides = JSON.stringify(parsed);
      } catch {
        finalEnvOverrides = JSON.stringify({ ANTHROPIC_AUTH_TOKEN: apiKey || "" });
      }
    } else {
      try {
        const parsed = JSON.parse(envOverrides || "{}");
        parsed["ANTHROPIC_API_KEY"] = apiKey || "";
        finalEnvOverrides = JSON.stringify(parsed);
      } catch {
        finalEnvOverrides = JSON.stringify({ ANTHROPIC_API_KEY: apiKey || "" });
      }
    }

    let roleModelsJson = (isEdit && editProvider?.role_models_json) ? editProvider.role_models_json : "{}";

    if (hasField("model_mapping")) {
      const hasAny = mapSonnet.trim() || mapOpus.trim() || mapHaiku.trim();
      if (hasAny) {
        if (!mapSonnet.trim() || !mapOpus.trim() || !mapHaiku.trim()) {
          setError(isZh
            ? '模型映射需要同时填写 Sonnet、Opus、Haiku 三个模型名称'
            : 'Model mapping requires all 3 model names (Sonnet, Opus, Haiku)');
          return;
        }
        const existing = (() => { try { return JSON.parse(roleModelsJson); } catch { return {}; } })();
        roleModelsJson = JSON.stringify({
          ...existing,
          sonnet: mapSonnet.trim(),
          opus: mapOpus.trim(),
          haiku: mapHaiku.trim(),
        });
      } else {
        const existing = (() => { try { return JSON.parse(roleModelsJson); } catch { return {}; } })();
        delete existing.sonnet;
        delete existing.opus;
        delete existing.haiku;
        roleModelsJson = JSON.stringify(existing);
      }
    }

    if (hasField("model_names")) {
      const existing = (() => { try { return JSON.parse(roleModelsJson); } catch { return {}; } })();
      if (modelName.trim()) {
        roleModelsJson = JSON.stringify({ ...existing, default: modelName.trim() });
      } else {
        delete existing.default;
        roleModelsJson = JSON.stringify(existing);
      }
    }

    for (const [label, val] of [
      ["Extra environment variables", finalEnvOverrides],
      ...(isEdit ? [["Headers", headersJson]] : []),
    ] as const) {
      if (val && val.trim()) {
        try { JSON.parse(val); } catch {
          setError(`${label} must be valid JSON`);
          return;
        }
      }
    }

    setSaving(true);
    try {
      await onSave({
        name: name.trim() || preset.name,
        protocol: preset.protocol,
        base_url: baseUrl.trim(),
        api_key: apiKey,
        env_overrides_json: finalEnvOverrides,
        role_models_json: roleModelsJson,
        headers_json: isEdit ? headersJson.trim() || "{}" : undefined,
        notes: isEdit ? notes.trim() : "",
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : (isEdit ? "Failed to update provider" : "Failed to add provider"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[28rem]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5">
            <ProviderIcon iconKey={preset.iconKey} />
            {isEdit ? t('provider.editProvider') : t('provider.connect')} {preset.name}
          </DialogTitle>
          <DialogDescription>
            {isZh ? preset.descriptionZh : preset.description}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 min-w-0">
          {hasField("name") && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t('provider.name')}</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={preset.name}
                className="text-sm"
              />
            </div>
          )}

          {hasField("base_url") && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t('provider.baseUrl')}</Label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com"
                className="text-sm font-mono"
              />
            </div>
          )}

          {hasField("api_key") && !isBuiltinProvider && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">
                {preset.key === "anthropic-thirdparty"
                  ? (authStyle === "auth_token" ? "Auth Token" : "API Key")
                  : preset.fields.find(f => f.key === "api_key")?.label || "API Key"}
              </Label>
              <div className="flex gap-2">
                {preset.key === "anthropic-thirdparty" && (
                  <Select
                    value={authStyle}
                    onValueChange={(v) => {
                      const newStyle = v as AuthStyle;
                      setAuthStyle(newStyle);
                      if (isEdit && editProvider?.api_key) {
                        if (newStyle !== initialAuthStyle) {
                          setApiKey("");
                        } else {
                          setApiKey(editProvider.api_key);
                        }
                      }
                    }}
                  >
                    <SelectTrigger className="w-[130px] shrink-0 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="api_key">API Key</SelectItem>
                      <SelectItem value="auth_token">Auth Token</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={authStyle === "auth_token" ? "token-..." : "sk-..."}
                  className="text-sm font-mono flex-1"
                  autoFocus
                />
              </div>
              {preset.key !== "anthropic-thirdparty" && (
                <p className="text-[11px] text-muted-foreground">
                  Auth: <span className="font-mono">{authStyle === "auth_token" ? "Authorization: Bearer ..." : "X-Api-Key: ..."}</span>
                </p>
              )}
              {preset.key === "anthropic-thirdparty" && baseUrl && (() => {
                const inferred = inferAuthStyleFromUrl(baseUrl);
                return inferred && inferred !== authStyle ? (
                  <p className="text-[11px] text-status-warning-foreground">
                    {isZh
                      ? `检测到此 URL 通常使用 ${inferred === 'auth_token' ? 'Auth Token' : 'API Key'} 认证方式`
                      : `This URL typically uses ${inferred === 'auth_token' ? 'Auth Token' : 'API Key'} authentication`}
                    {' '}
                    <Button
                      variant="link"
                      className="h-auto p-0 text-[11px] text-status-warning-foreground underline hover:no-underline"
                      onClick={() => setAuthStyle(inferred)}
                    >
                      {isZh ? '切换' : 'Switch'}
                    </Button>
                  </p>
                ) : null;
              })()}
            </div>
          )}

          {hasField("model_names") && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t('provider.modelName' as TranslationKey)}</Label>
              <Input
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder="ark-code-latest"
                className="text-sm font-mono"
              />
              <p className="text-[11px] text-muted-foreground">
                {isZh
                  ? '在服务商控制台配置的模型名称，如 ark-code-latest、doubao-seed-2.0-code'
                  : 'Model name configured in provider console, e.g. ark-code-latest'}
              </p>
            </div>
          )}

          {hasField("env_overrides") && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t('provider.extraEnvVars')} (JSON)</Label>
              <Textarea
                value={envOverrides}
                onChange={(e) => setEnvOverrides(e.target.value)}
                className="text-sm font-mono min-h-[80px]"
                rows={3}
              />
            </div>
          )}

          {!hasField("env_overrides") && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground h-auto px-0 py-0"
                onClick={() => setShowAdvanced(!showAdvanced)}
              >
                {showAdvanced ? <CaretUp size={12} /> : <CaretDown size={12} />}
                {t('provider.advancedOptions')}
              </Button>
              {showAdvanced && (
                <div className="space-y-4 border-t border-border/50 pt-3">
                  {hasField("model_mapping") && (
                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">
                        {isZh ? '模型名称映射' : 'Model Name Mapping'}
                      </Label>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        {isZh
                          ? '如果服务商使用不同的模型名称（如 claude-sonnet-4-6），在此映射。留空则使用默认名称（sonnet / opus / haiku）。'
                          : 'Map model names if the provider uses different IDs (e.g. claude-sonnet-4-6). Leave empty to use defaults (sonnet / opus / haiku).'}
                      </p>
                      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 items-center">
                        <span className="text-xs text-muted-foreground text-right">Sonnet</span>
                        <Input
                          value={mapSonnet}
                          onChange={(e) => setMapSonnet(e.target.value)}
                          placeholder="claude-sonnet-4-6"
                          className="text-sm font-mono h-8"
                        />
                        <span className="text-xs text-muted-foreground text-right">Opus</span>
                        <Input
                          value={mapOpus}
                          onChange={(e) => setMapOpus(e.target.value)}
                          placeholder="claude-opus-4-6"
                          className="text-sm font-mono h-8"
                        />
                        <span className="text-xs text-muted-foreground text-right">Haiku</span>
                        <Input
                          value={mapHaiku}
                          onChange={(e) => setMapHaiku(e.target.value)}
                          placeholder="claude-haiku-4-5-20251001"
                          className="text-sm font-mono h-8"
                        />
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">{t('provider.extraEnvVars')} (JSON)</Label>
                    <Textarea
                      value={envOverrides}
                      onChange={(e) => setEnvOverrides(e.target.value)}
                      className="text-sm font-mono min-h-[60px]"
                      rows={3}
                    />
                  </div>

                  {isEdit && (
                    <>
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground">Headers (JSON)</Label>
                        <Textarea
                          value={headersJson}
                          onChange={(e) => setHeadersJson(e.target.value)}
                          placeholder='{"X-Custom-Header": "value"}'
                          className="text-sm font-mono min-h-[60px]"
                          rows={2}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground">Env Overrides (JSON)</Label>
                        <Textarea
                          value={envOverridesJson}
                          onChange={(e) => setEnvOverridesJson(e.target.value)}
                          placeholder='{"CLAUDE_CODE_USE_BEDROCK": "1"}'
                          className="text-sm font-mono min-h-[60px]"
                          rows={2}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs text-muted-foreground">{t('provider.notes')}</Label>
                        <Textarea
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder={t('provider.notesPlaceholder')}
                          className="text-sm"
                          rows={2}
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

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
              {saving && <SpinnerGap size={16} className="animate-spin" />}
              {saving ? t('provider.saving') : isEdit ? t('provider.update') : t('provider.connect')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}