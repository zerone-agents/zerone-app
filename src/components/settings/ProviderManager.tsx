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
  getIconKeyForProvider,
  type VendorPreset,
} from "@/lib/provider-catalog";
import { useProviderMutations } from "@/hooks/useProviderMutations";
import { useProviderRefresh, useProviderVersion } from "@/hooks/useProviderContext";
import { syncProviderCatalogRemotely } from "@/lib/provider-catalog-client";
import type { ApiProvider, ProviderModelGroup } from "@/types";
import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function ProviderManager() {
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { t } = useTranslation();

  const triggerRefresh = useProviderRefresh();
  const providerVersion = useProviderVersion();

  const [formOpen, setFormOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ApiProvider | null>(null);

  const [connectPreset, setConnectPreset] = useState<VendorPreset | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [presetEditProvider, setPresetEditProvider] = useState<ApiProvider | null>(null);
  const [editInitialCustomModels, setEditInitialCustomModels] = useState<import('@/types').CustomModelEntry[]>([]);

  const [deleteTarget, setDeleteTarget] = useState<ApiProvider | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [providerGroups, setProviderGroups] = useState<ProviderModelGroup[]>([]);
  const [globalDefaultModel, setGlobalDefaultModel] = useState('');
  const [globalDefaultSelectionId, setGlobalDefaultSelectionId] = useState('');
  const [globalDefaultProvider, setGlobalDefaultProvider] = useState('');
  const [presets, setPresets] = useState<VendorPreset[]>([]);

  const presetByKey = new Map(presets.map(p => [p.key, p]));

  const refreshProviders = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch("/api/providers");
      if (!res.ok) throw new Error("Failed to load providers");
      const data = await res.json();
      setProviders(data.providers || []);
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
        setGlobalDefaultSelectionId(data.options.default_model_selection_id || '');
        setGlobalDefaultProvider(data.options.default_model_provider || '');
      }
    }
  }, []);

  const refreshPresets = useCallback(async () => {
    try {
      const res = await fetch('/api/providers/presets');
      if (res.ok) {
        const data = await res.json();
        setPresets(data.presets || []);
      }
    } catch {
      // best-effort, ignore
    }
  }, []);

  const syncCatalog = useCallback(async () => {
    try {
      await syncProviderCatalogRemotely('provider-settings');
    } catch {
      // best-effort sync, ignore errors
    }
  }, []);

  const mutations = useProviderMutations(() => {
    refreshProviders();
    refreshModels();
    triggerRefresh();
  });

  useEffect(() => {
    syncCatalog().then(() => {
      refreshProviders();
      refreshModels();
      refreshPresets();
    });
  }, [syncCatalog, refreshProviders, refreshModels, refreshPresets, providerVersion]);

  const handleEdit = (provider: ApiProvider) => {
    const matchedPreset = provider.preset_key ? presetByKey.get(provider.preset_key) : undefined;
    if (matchedPreset) {
      const presetModelIds = new Set(matchedPreset.defaultModels.map(m => m.modelId));
      const group = providerGroups.find(g => g.provider_id === provider.id);
      const customModels = group
        ? group.models
            .filter(m => !presetModelIds.has(m.value))
            .map(m => ({ modelId: m.value, displayName: m.label, contextWindow: m.contextWindow, efforts: m.efforts }))
        : [];
      setEditInitialCustomModels(customModels);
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
        if ((checkData.providers || []).some((p: ApiProvider) => p.preset_key === preset.key)) return;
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

  const handleGlobalDefaultModelChange = useCallback(async (compositeValue: string) => {
    if (compositeValue === '__auto__') {
      setGlobalDefaultModel('');
      setGlobalDefaultSelectionId('');
      setGlobalDefaultProvider('');
      await mutations.updateOptions('__global__', {
        default_model: '',
        default_model_selection_id: '',
        default_model_provider: '',
        legacy_default_provider_id: '',
      });
    } else {
      const sepIdx = compositeValue.indexOf('::');
      const pid = compositeValue.slice(0, sepIdx);
      const selectionId = compositeValue.slice(sepIdx + 2);
      const group = providerGroups.find(entry => entry.provider_id === pid);
      const selected = group?.models.find(entry => entry.selectionId === selectionId);
      if (!selected) return;
      setGlobalDefaultModel(selected.value);
      setGlobalDefaultSelectionId(selectionId);
      setGlobalDefaultProvider(pid);
      await mutations.updateOptions('__global__', {
        default_model: selected.value,
        default_model_selection_id: selectionId,
        default_model_provider: pid,
        legacy_default_provider_id: pid,
      });
    }
  }, [mutations, providerGroups]);

  const sorted = [...providers].sort((a, b) => a.sort_order - b.sort_order);

  const presetsByCategory = {
    builtin: presets.filter((p: VendorPreset) => p.builtin),
    thirdparty: presets.filter((p: VendorPreset) => !p.builtin),
  };

  const connectedBuiltinKeys = new Set(
    providers
      .filter((p: ApiProvider) => p.is_builtin)
      .map((p: ApiProvider) => p.preset_key)
      .filter(Boolean),
  );
  const availableBuiltin = presetsByCategory.builtin.filter(
    (p: VendorPreset) => !connectedBuiltinKeys.has(p.key),
  );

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
              value={globalDefaultModel && globalDefaultSelectionId ? `${globalDefaultProvider}::${globalDefaultSelectionId}` : '__auto__'}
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
                    {group.models.map((m, index) => (
                      <SelectItem
                        key={`${group.provider_id}::${m.value}::${index}`}
                        value={`${group.provider_id}::${m.selectionId}`}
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
                    <ProviderIcon iconKey={presetByKey.get(provider.preset_key || '')?.iconKey ?? getIconKeyForProvider(provider.name)} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{provider.name}</span>
                      {!provider.is_builtin && (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                          {provider.api_key
                            ? (provider.preset_key && presetByKey.get(provider.preset_key)?.authStyle === "auth_token" ? "Auth Token" : "API Key")
                            : t('provider.configured')}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {!provider.is_builtin && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        title="Edit"
                        onClick={() => handleEdit(provider)}
                      >
                        <PencilSimple size={12} />
                      </Button>
                    )}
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

          {availableBuiltin.length > 0 && (
            <div className="mb-1">
              <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                {t('provider.defaultProviders')}
              </h4>
              {availableBuiltin.map((preset: VendorPreset) => (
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
                      {t(preset.descriptionKey as TranslationKey)}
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

          {presetsByCategory.thirdparty.length > 0 && (
            <div className="mb-1">
              <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                {t('provider.chatProviders')}
              </h4>
              {presetsByCategory.thirdparty.map((preset: VendorPreset) => (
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
                      {t(preset.descriptionKey as TranslationKey)}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    className="shrink-0 gap-1"
                    onClick={() => handleOpenPresetDialog(preset)}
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
        initialCustomModels={editInitialCustomModels}
        presets={presets}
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
