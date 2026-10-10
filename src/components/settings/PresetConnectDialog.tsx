"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { SpinnerGap } from "@/components/ui/icon";
import { ProviderIcon } from "./provider-icons";
import { EffortTagEditor } from "./EffortTagEditor";
import type { VendorPreset, AuthStyle } from "@/lib/provider-catalog";
import type { ApiProvider, CustomModelEntry } from "@/types";
import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";

function inferAuthStyleFromUrl(url: string, presets: VendorPreset[]): "api_key" | "auth_token" | null {
  if (!url) return null;
  const urlLower = url.toLowerCase();
  for (const p of presets) {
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
  initialCustomModels?: CustomModelEntry[];
  presets?: VendorPreset[];
}

export function PresetConnectDialog({
  preset,
  open,
  onOpenChange,
  onSave,
  editProvider,
  initialCustomModels,
  presets = [],
}: PresetConnectDialogProps) {
  const isEdit = !!editProvider;
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [name, setName] = useState("");
  const [modelName, setModelName] = useState("");
  const [authStyle, setAuthStyle] = useState<AuthStyle>("api_key");
  const [initialAuthStyle, setInitialAuthStyle] = useState<AuthStyle>("api_key");
  const [customModels, setCustomModels] = useState<CustomModelEntry[]>([]);
  const showModelCatalog = (preset?.defaultModels.length ?? 0) > 0 || preset?.key === 'anthropic-thirdparty' || preset?.key === 'openai-thirdparty';
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testError, setTestError] = useState<string | null>(null);
  const [testedCredentials, setTestedCredentials] = useState<string | null>(null);
  const credentials = JSON.stringify([apiKey, baseUrl.trim(), authStyle]);
  const apiKeyChanged = isEdit && apiKey !== (editProvider?.api_key ?? '');
  const requiresTest = !preset?.builtin && (!isEdit || apiKeyChanged);
  const testPassed = testStatus === 'success' && testedCredentials === credentials;
  const { t } = useTranslation();
  const isZh = t('nav.settings') === '设置';
  const isBuiltinProvider = isEdit && editProvider?.is_builtin === 1;

  useEffect(() => {
    if (!open || !preset) return;
    setError(null);
    setSaving(false);
    setTestStatus('idle');
    setTestError(null);
    setTestedCredentials(null);

    if (isEdit && editProvider) {
      setName(editProvider.name);
      setBaseUrl(editProvider.base_url || "");
      setApiKey(editProvider.api_key || "");
      setAuthStyle(preset.authStyle === "auth_token" ? "auth_token" : "api_key");
      setInitialAuthStyle(preset.authStyle === "auth_token" ? "auth_token" : "api_key");
      try {
        const rm = JSON.parse(editProvider.role_models_json || "{}");
        setModelName(rm.default || "");
      } catch {
        setModelName("");
      }
      setCustomModels(initialCustomModels ?? []);
    } else {
      setApiKey("");
      setBaseUrl(preset.baseUrl);
      setName(preset.name);
      setModelName("");
      setAuthStyle(preset.authStyle === "auth_token" ? "auth_token" : "api_key");
      setInitialAuthStyle(preset.authStyle === "auth_token" ? "auth_token" : "api_key");
      setCustomModels([]);
    }
  }, [open, preset, isEdit, editProvider, initialCustomModels]);

  const hasField = (key: string) => preset?.fields?.some(f => f.key === key) ?? false;

  const handleTest = async () => {
    if (!preset) return;
    setTestError(null);

    for (const field of preset.fields) {
      if (field.required) {
        const value = field.key === 'name' ? name : field.key === 'base_url' ? baseUrl : field.key === 'api_key' ? apiKey : '';
        if (!value.trim()) {
          setTestStatus('error');
          setTestError(t('provider.testRequired' as TranslationKey));
          return;
        }
      }
    }

    const needsCustomModel = preset.defaultModels.length === 0 && showModelCatalog;
    const testModel = needsCustomModel
      ? customModels.find(m => m.modelId.trim())?.modelId
      : preset.defaultModels[0]?.modelId;

    if (needsCustomModel && !testModel) {
      setTestStatus('error');
      setTestError(t('provider.testModelRequired' as TranslationKey));
      return;
    }

    setTestStatus('testing');
    try {
      const res = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset_key: preset.key,
          base_url: baseUrl.trim() || preset.baseUrl,
          ...(isEdit && !apiKeyChanged
            ? { provider_id: editProvider?.id }
            : { api_key: apiKey }),
          model: testModel,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setTestedCredentials(credentials);
        setTestStatus('success');
      } else {
        setTestStatus('error');
        setTestError(data.error || t('provider.testFailed' as TranslationKey));
      }
    } catch (err) {
      setTestStatus('error');
      setTestError(err instanceof Error ? err.message : 'Network error');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preset) return;
    if (requiresTest && !testPassed) return;
    setError(null);

    if (isEdit && authStyle !== initialAuthStyle && (!apiKey || apiKey.startsWith("***"))) {
      setError(isZh
        ? '切换认证方式后需要重新输入密钥'
        : 'Please re-enter the key after changing auth style');
      return;
    }

    let roleModelsJson = (isEdit && editProvider?.role_models_json) ? editProvider.role_models_json : "{}";

    if (hasField("model_names")) {
      const existing = (() => { try { return JSON.parse(roleModelsJson); } catch { return {}; } })();
      if (modelName.trim()) {
        roleModelsJson = JSON.stringify({ ...existing, default: modelName.trim() });
      } else {
        delete existing.default;
        roleModelsJson = JSON.stringify(existing);
      }
    }

    setSaving(true);
    try {
      const finalRoleModelsJson = showModelCatalog
        ? (() => {
            const existing = (() => { try { return JSON.parse(roleModelsJson); } catch { return {}; } })();
            if (customModels.length > 0) {
              existing._custom_models = customModels.map(m => m.modelId);
            } else {
              delete existing._custom_models;
            }
            return JSON.stringify(existing);
          })()
        : roleModelsJson;

      await onSave({
        name: name.trim() || preset.name,
        protocol: preset.protocol,
        base_url: baseUrl.trim(),
        api_key: apiKey,
        role_models_json: finalRoleModelsJson,
        ...(showModelCatalog ? { custom_models: customModels } : {}),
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
      {preset && (
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[42rem]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5">
              <ProviderIcon iconKey={preset.iconKey} />
              {isEdit ? t('provider.editProvider') : t('provider.connect')} {preset.name}
            </DialogTitle>
            <DialogDescription>
              {t(preset.descriptionKey as TranslationKey)}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4 min-w-0">
            {hasField("name") && (isEdit || preset?.fields?.find(f => f.key === 'name')?.required) && (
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
                    : t((preset.fields.find(f => f.key === "api_key")?.labelKey ?? 'provider.field.api_key') as TranslationKey)}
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
                  const inferred = inferAuthStyleFromUrl(baseUrl, presets);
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

            {showModelCatalog && preset.defaultModels.length > 0 && (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">{t('provider.presetModels' as TranslationKey)}</Label>
                <div className="flex flex-wrap gap-1.5">
                  {preset.defaultModels.map((m, index) => (
                    <span
                      key={`${m.modelId}-${index}`}
                      className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs font-medium"
                    >
                      {m.displayName}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {showModelCatalog && (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">{t('provider.customModels' as TranslationKey)}</Label>
                <div className="space-y-2">
                  {customModels.length > 0 && (
                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem_9rem_1.5rem] items-end gap-2 px-0.5">
                      <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                        {t('provider.modelId' as TranslationKey)}
                      </Label>
                      <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                        {t('provider.displayName' as TranslationKey)}
                      </Label>
                      <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                        {t('provider.contextWindow' as TranslationKey)}
                      </Label>
                      <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                        {t('provider.effort' as TranslationKey)}
                      </Label>
                      <span aria-hidden="true" />
                    </div>
                  )}
                  {customModels.map((model, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem_9rem_1.5rem] items-center gap-2"
                    >
                      <Input
                        value={model.modelId}
                        onChange={(e) => {
                          const next = [...customModels];
                          next[idx] = { ...next[idx], modelId: e.target.value };
                          setCustomModels(next);
                        }}
                        placeholder={t('provider.customModelPlaceholder' as TranslationKey)}
                        className="h-8 min-w-0 flex-1 font-mono text-sm"
                      />
                      <Input
                        value={model.displayName ?? ''}
                        onChange={(e) => {
                          const next = [...customModels];
                          next[idx] = { ...next[idx], displayName: e.target.value };
                          setCustomModels(next);
                        }}
                        placeholder={t('provider.displayNamePlaceholder' as TranslationKey)}
                        aria-label={t('provider.displayName' as TranslationKey)}
                        className="h-8 min-w-0 flex-1 text-sm"
                      />
                      <Input
                        value={model.contextWindow != null ? model.contextWindow.toLocaleString() : ''}
                        onChange={(e) => {
                          const next = [...customModels];
                          const digits = e.target.value.replace(/[^0-9]/g, '');
                          next[idx] = { ...next[idx], contextWindow: digits ? Number(digits) : undefined };
                          setCustomModels(next);
                        }}
                        placeholder="200,000"
                        className="h-8 w-full text-sm"
                        inputMode="numeric"
                      />
                      <EffortTagEditor
                        efforts={model.efforts}
                        onChange={(efforts) => {
                          const next = [...customModels];
                          next[idx] = { ...next[idx], efforts: efforts.length > 0 ? efforts : undefined };
                          setCustomModels(next);
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="justify-self-center"
                        onClick={() => {
                          setCustomModels(customModels.filter((_, i) => i !== idx));
                        }}
                      >
                        <span className="text-xs text-muted-foreground">&#x2715;</span>
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-xs text-muted-foreground"
                    onClick={() => setCustomModels([...customModels, { modelId: '', contextWindow: 200000 }])}
                  >
                    + {t('provider.addCustomModel' as TranslationKey)}
                  </Button>
                </div>
              </div>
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
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleTest}
                  disabled={testStatus === 'testing' || saving}
                  className="gap-2"
                >
                  {testStatus === 'testing' && <SpinnerGap size={16} className="animate-spin" />}
                  {testStatus === 'testing' ? t('provider.testing' as TranslationKey) : t('provider.test' as TranslationKey)}
                </Button>
              <Button
                type="submit"
                disabled={saving || (requiresTest && !testPassed)}
                className="gap-2"
              >
                {saving && <SpinnerGap size={16} className="animate-spin" />}
                {saving ? t('provider.saving') : isEdit ? t('provider.update') : t('provider.connect')}
              </Button>
            </DialogFooter>
            {testError && (
              <p className="text-sm text-destructive">{testError}</p>
            )}
            {testPassed && (
              <p className="text-sm" style={{ color: 'var(--status-success-foreground)' }}>{t('provider.testSuccess' as TranslationKey)}</p>
            )}
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
