"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SpinnerGap, PencilSimple } from "@/components/ui/icon";
import { ProviderIcon } from "./provider-icons";
import { ProviderForm } from "./ProviderForm";
import { PresetConnectDialog } from "./PresetConnectDialog";
import {
  VENDOR_PRESETS,
  findPresetForLegacy,
  getIconKeyForProvider,
  getPreset,
  type VendorPreset,
} from "@/lib/provider-catalog";
import { useProviderMutations } from "@/hooks/useProviderMutations";
import { useProviderRefresh, useProviderVersion } from "@/hooks/useProviderContext";
import type { ApiProvider, ProviderModelGroup } from "@/types";
import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";
import { ProviderOptionsSection } from "./ProviderOptionsSection";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

function getGeminiImageModel(provider: ApiProvider): string {
  try {
    const env = JSON.parse(provider.env_overrides_json || "{}");
    return env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
  } catch {
    return "gemini-2.5-flash-image";
  }
}

const GEMINI_IMAGE_MODELS = [
  { value: "gemini-2.5-flash-image", label: "Nano Banana" },
  { value: "gemini-3-pro-image-preview", label: "Nano Banana Pro" },
  { value: "gemini-3.1-flash-image-preview", label: "Nano Banana 2" },
];

export function ProviderManager() {
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [envDetected, setEnvDetected] = useState<Record<string, string>>({});
  const { t } = useTranslation();
  const isZh = t('nav.chats') === '对话';
  const triggerRefresh = useProviderRefresh();
  const providerVersion = useProviderVersion();

  const [formOpen, setFormOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ApiProvider | null>(null);

  const [connectPreset, setConnectPreset] = useState<VendorPreset | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [presetEditProvider, setPresetEditProvider] = useState<ApiProvider | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ApiProvider | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [providerGroups, setProviderGroups] = useState<ProviderModelGroup[]>([]);
  const [globalDefaultModel, setGlobalDefaultModel] = useState('');
  const [globalDefaultProvider, setGlobalDefaultProvider] = useState('');

  const refreshProviders = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch("/api/providers");
      if (!res.ok) throw new Error("Failed to load providers");
      const data = await res.json();
      setProviders(data.providers || []);
      setEnvDetected(data.env_detected || {});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load providers");
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshModels = useCallback(async () => {
    const [modelsRes, optionsRes] = await Promise.all([
      fetch('/api/providers/models'),
      fetch('/api/providers/options?providerId=__global__'),
    ]);
    if (modelsRes.ok) {
      const data = await modelsRes.json();
      if (data?.groups) setProviderGroups(data.groups);
    }
    if (optionsRes.ok) {
      const data = await optionsRes.json();
      if (data?.options?.default_model) {
        setGlobalDefaultModel(data.options.default_model);
        setGlobalDefaultProvider(data.options.default_model_provider || '');
      }
    }
  }, []);

  const mutations = useProviderMutations(() => {
    refreshProviders();
    refreshModels();
    triggerRefresh();
  });

  useEffect(() => {
    refreshProviders();
    refreshModels();
  }, [refreshProviders, refreshModels, providerVersion]);

  const handleEdit = (provider: ApiProvider) => {
    const matchedPreset = findPresetForLegacy(provider.base_url || undefined, provider.protocol);
    if (matchedPreset) {
      setEditingProvider(null);
      setConnectPreset(matchedPreset);
      setPresetEditProvider(provider);
      setConnectDialogOpen(true);
    } else {
      setPresetEditProvider(null);
      setEditingProvider(provider);
      setFormOpen(true);
    }
  };

  const handleEditSave = async (data: Record<string, unknown>) => {
    const target = presetEditProvider || editingProvider;
    if (!target) return;
    await mutations.updateProvider(target.id, data);
  };

  const handlePresetAdd = async (data: Record<string, unknown>) => {
    if (!connectPreset) return;
    await mutations.createFromPreset(connectPreset.key, data);
  };

  const handleBuiltinConnect = useCallback(async (preset: VendorPreset) => {
    try {
      setError(null);
      const checkRes = await fetch("/api/providers");
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        if ((checkData.providers || []).some((p: ApiProvider) => p.is_builtin)) return;
      }
await mutations.createFromPreset(preset.key, {
        name: preset.name,
        notes: "Built-in free plan",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect provider");
    }
  }, [mutations]);

  const handleOpenPresetDialog = (preset: VendorPreset) => {
    setConnectPreset(preset);
    setPresetEditProvider(null);
    setConnectDialogOpen(true);
  };

  const handleDisconnect = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await mutations.deleteProvider(deleteTarget.id);
    } catch { /* ignore */ } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const handleImageModelChange = useCallback(async (provider: ApiProvider, model: string) => {
    try {
      const env = JSON.parse(provider.env_overrides_json || '{}');
      env.GEMINI_IMAGE_MODEL = model;
      await mutations.updateProvider(provider.id, {
        name: provider.name,
        protocol: provider.protocol,
        base_url: provider.base_url,
        api_key: provider.api_key,
        env_overrides_json: JSON.stringify(env),
        notes: provider.notes,
      });
    } catch { /* ignore */ }
  }, [mutations]);

  const handleGlobalDefaultModelChange = useCallback(async (compositeValue: string) => {
    if (compositeValue === '__auto__') {
      setGlobalDefaultModel('');
      setGlobalDefaultProvider('');
      await mutations.updateOptions('__global__', {
        default_model: '',
        default_model_provider: '',
        legacy_default_provider_id: '',
      });
    } else {
      const sepIdx = compositeValue.indexOf('::');
      const pid = compositeValue.slice(0, sepIdx);
      const model = compositeValue.slice(sepIdx + 2);
      setGlobalDefaultModel(model);
      setGlobalDefaultProvider(pid);
      await mutations.updateOptions('__global__', {
        default_model: model,
        default_model_provider: pid,
        legacy_default_provider_id: pid,
      });
    }
  }, [mutations]);

  const sorted = [...providers].sort((a, b) => a.sort_order - b.sort_order);

  const presetsByCategory = {
    builtin: VENDOR_PRESETS.filter(p => p.builtin),
    local: VENDOR_PRESETS.filter(p => p.category === 'local'),
    chat: VENDOR_PRESETS.filter(p => !p.builtin && (p.category || 'chat') === 'chat'),
    media: VENDOR_PRESETS.filter(p => p.category === 'media'),
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-md bg-destructive/10 p-3">
          <p className="text-sm text-destructive">{error}</p>
        </div>
      )}

      <div className="rounded-lg border border-border/50 p-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-medium">{t('settings.defaultModel' as TranslationKey)}</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t('settings.defaultModelDesc' as TranslationKey)}
            </p>
          </div>
          {providerGroups.length > 0 && (
            <Select
              value={globalDefaultModel ? `${globalDefaultProvider}::${globalDefaultModel}` : '__auto__'}
              onValueChange={handleGlobalDefaultModelChange}
            >
              <SelectTrigger className="w-[160px] h-7 text-[11px] shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__auto__">
                  {t('settings.defaultModelAuto' as TranslationKey)}
                </SelectItem>
                {providerGroups.map(group => (
                  <SelectGroup key={group.provider_id}>
                    <SelectLabel className="text-[10px] text-muted-foreground">
                      {group.provider_name}
                    </SelectLabel>
                    {group.models.map(m => (
                      <SelectItem
                        key={`${group.provider_id}::${m.value}`}
                        value={`${group.provider_id}::${m.value}`}
                      >
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
          <SpinnerGap size={16} className="animate-spin" />
          <p className="text-sm">{t('common.loading')}</p>
        </div>
      )}

      {!loading && (
        <div className="rounded-lg border border-border/50 p-4 space-y-2">
          <h3 className="text-sm font-medium mb-1">{t('provider.connectedProviders')}</h3>

          {sorted.length > 0 ? (
            sorted.map((provider) => (
              <div
                key={provider.id}
                className="py-2.5 px-1 border-b border-border/30 last:border-b-0"
              >
                <div className="flex items-center gap-3">
                  <div className="shrink-0 w-[22px] flex justify-center">
                    <ProviderIcon iconKey={getIconKeyForProvider(provider.name, provider.base_url || undefined)} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{provider.name}</span>
                      {provider.protocol === 'claude-code' && Object.keys(envDetected).length > 0 && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-status-success-foreground border-status-success-border">
                          ENV
                        </Badge>
                      )}
                      {!provider.is_builtin && (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                          {provider.api_key
                            ? (provider.env_overrides_json?.includes("ANTHROPIC_AUTH_TOKEN") ? "Auth Token" : "API Key")
                            : provider.protocol === 'claude-code'
                              ? (Object.keys(envDetected).length > 0 ? 'ENV' : t('provider.configured'))
                              : t('provider.configured')}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title="Edit"
                      onClick={() => handleEdit(provider)}
                    >
                      <PencilSimple size={12} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-destructive hover:text-destructive"
                      onClick={() => setDeleteTarget(provider)}
                    >
                      {t('provider.disconnect')}
                    </Button>
                  </div>
                </div>
                {provider.protocol !== 'gemini-image' && (provider.base_url === 'https://api.anthropic.com' || provider.protocol === 'claude-code') && (
                  <ProviderOptionsSection
                    providerId={provider.id}
                    showThinkingOptions
                  />
                )}
                {provider.protocol === 'gemini-image' && (
                  <div className="ml-[34px] mt-2 flex items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground mr-1">{isZh ? '模型' : 'Model'}:</span>
                    {GEMINI_IMAGE_MODELS.map((m) => {
                      const isActive = getGeminiImageModel(provider) === m.value;
                      return (
                        <Button
                          key={m.value}
                          variant="ghost"
                          size="sm"
                          onClick={() => handleImageModelChange(provider, m.value)}
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium border h-auto ${
                            isActive
                              ? 'bg-primary/10 text-primary border-primary/30'
                              : 'text-muted-foreground border-border/60 hover:text-foreground hover:border-foreground/30 hover:bg-accent/50'
                          }`}
                        >
                          {m.label}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground py-4 text-center">
              {t('provider.noConnected')}
            </p>
          )}
        </div>
      )}

      {!loading && (
        <div className="rounded-lg border border-border/50 p-4">
          <h3 className="text-sm font-medium mb-1">{t('provider.addProviderSection')}</h3>
          <p className="text-xs text-muted-foreground mb-3">
            {t('provider.addProviderDesc')}
          </p>

          {!providers.some(ep => ep.is_builtin) && presetsByCategory.builtin.length > 0 && (
            <div className="mb-1">
              <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                {t('provider.defaultProviders')}
              </h4>
              {presetsByCategory.builtin.map((preset) => (
                <div
                  key={preset.key}
                  className="flex items-center gap-3 py-2.5 px-1 border-b border-border/30 last:border-b-0"
                >
                  <div className="shrink-0 w-[22px] flex justify-center">
                    <ProviderIcon iconKey={preset.iconKey} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium">{preset.name}</span>
                    <p className="text-xs text-muted-foreground truncate">
                      {isZh ? preset.descriptionZh : preset.description}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0 gap-1"
                    onClick={() => handleBuiltinConnect(preset)}
                  >
                    + {t('provider.connect')}
                  </Button>
                </div>
              ))}
            </div>
          )}

          {presetsByCategory.local.length > 0 && (
            <div className="mb-1">
              <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                {t('provider.localProviders')}
              </h4>
              {presetsByCategory.local.map((preset) => (
                <div
                  key={preset.key}
                  className="flex items-center gap-3 py-2.5 px-1 border-b border-border/30 last:border-b-0"
                >
                  <div className="shrink-0 w-[22px] flex justify-center">
                    <ProviderIcon iconKey={preset.iconKey} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium">{preset.name}</span>
                    <p className="text-xs text-muted-foreground truncate">
                      {isZh ? preset.descriptionZh : preset.description}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0 gap-1"
                    onClick={() => preset.builtin
                      ? handleBuiltinConnect(preset)
                      : handleOpenPresetDialog(preset)
                    }
                  >
                    + {t('provider.connect')}
                  </Button>
                </div>
              ))}
            </div>
          )}

          {presetsByCategory.chat.length > 0 && (
            <div className="mb-1">
              <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                {t('provider.chatProviders')}
              </h4>
              {presetsByCategory.chat.map((preset) => (
                <div
                  key={preset.key}
                  className="flex items-center gap-3 py-2.5 px-1 border-b border-border/30 last:border-b-0"
                >
                  <div className="shrink-0 w-[22px] flex justify-center">
                    <ProviderIcon iconKey={preset.iconKey} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium">{preset.name}</span>
                    <p className="text-xs text-muted-foreground truncate">
                      {isZh ? preset.descriptionZh : preset.description}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0 gap-1"
                    onClick={() => preset.builtin
                      ? handleBuiltinConnect(preset)
                      : handleOpenPresetDialog(preset)
                    }
                  >
                    + {t('provider.connect')}
                  </Button>
                </div>
              ))}
            </div>
          )}

          {presetsByCategory.media.length > 0 && (
            <div className="mt-4 pt-3 border-t border-border/30">
              <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                {t('provider.mediaProviders')}
              </h4>
              {presetsByCategory.media.map((preset) => (
                <div
                  key={preset.key}
                  className="flex items-center gap-3 py-2.5 px-1 border-b border-border/30 last:border-b-0"
                >
                  <div className="shrink-0 w-[22px] flex justify-center">
                    <ProviderIcon iconKey={preset.iconKey} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium">{preset.name}</span>
                    <p className="text-xs text-muted-foreground truncate">
                      {isZh ? preset.descriptionZh : preset.description}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0 gap-1"
                    onClick={() => preset.builtin
                      ? handleBuiltinConnect(preset)
                      : handleOpenPresetDialog(preset)
                    }
                  >
                    + {t('provider.connect')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ProviderForm
        open={formOpen}
        onOpenChange={setFormOpen}
        mode="edit"
        provider={editingProvider}
        onSave={handleEditSave}
        initialPreset={null}
      />

      <PresetConnectDialog
        preset={connectPreset}
        open={connectDialogOpen}
        onOpenChange={(open) => {
          setConnectDialogOpen(open);
          if (!open) setPresetEditProvider(null);
        }}
        onSave={presetEditProvider ? handleEditSave : handlePresetAdd}
        editProvider={presetEditProvider}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('provider.disconnectProvider')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('provider.disconnectConfirm', { name: deleteTarget?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDisconnect}
              disabled={deleting}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              {deleting ? t('provider.disconnecting') : t('provider.disconnect')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}