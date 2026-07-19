'use client';

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { Message, SessionResponse, FileAttachment, StreamingBlock, PermissionRequestEvent } from '@/types';
import { MessageList } from '@/components/chat/MessageList';
import { MessageInput } from '@/components/chat/MessageInput';


import { PermissionPrompt } from '@/components/chat/PermissionPrompt';
import { ChatEmptyState } from '@/components/chat/ChatEmptyState';
import { ErrorBanner } from '@/components/ui/error-banner';
import { FolderPicker } from '@/components/chat/FolderPicker';
import { useNativeFolderPicker } from '@/hooks/useNativeFolderPicker';
import { useTranslation } from '@/hooks/useTranslation';
import { usePanel } from '@/hooks/usePanel';
import { useProviderVersion } from '@/hooks/useProviderContext';
import { useQuickTasks, type QuickTask } from '@/lib/quick-tasks';
import { QuickTasksSection } from '@/components/chat/QuickTaskCards';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
import { resolveRemoteAgentId } from '@/lib/agent-selection';
async function resolveDefaultModel(): Promise<{ model: string; provider_id: string; model_selection_id: string }> {
  const fallback = {
    model: localStorage.getItem('zerone:last-model') || '',
    provider_id: localStorage.getItem('zerone:last-provider-id') || '',
    model_selection_id: '',
  };

  try {
    const [modelsRes, globalRes] = await Promise.all([
      fetch('/api/providers/models'),
      fetch('/api/providers/options?providerId=__global__'),
    ]);

    const modelsData = modelsRes.ok ? await modelsRes.json() : null;
    const globalData = globalRes.ok ? await globalRes.json() : null;

    if (!modelsData?.groups || modelsData.groups.length === 0) return fallback;

    const groups = modelsData.groups as Array<{ provider_id: string; models: Array<{ value: string; selectionId?: string }> }>;
    const globalDefaultModel = globalData?.options?.default_model || '';
    const globalDefaultProvider = globalData?.options?.default_model_provider || '';

    if (globalDefaultModel && globalDefaultProvider) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models.some(m => m.value === globalDefaultModel)) {
        const model = targetGroup.models.find(m => m.value === globalDefaultModel)!;
        return { model: model.value, provider_id: globalDefaultProvider, model_selection_id: model.selectionId || model.value };
      }
    }

    if (globalDefaultProvider && !globalDefaultModel) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models?.length) {
        return { model: targetGroup.models[0].value, provider_id: globalDefaultProvider, model_selection_id: targetGroup.models[0].selectionId || targetGroup.models[0].value };
      }
    }

    const savedProvider = localStorage.getItem('zerone:last-provider-id') || '';
    const savedModel = localStorage.getItem('zerone:last-model') || '';
    const validProvider = groups.find(g => g.provider_id === savedProvider);
    const resolvedGroup = validProvider || groups[0];
    const resolvedPid = resolvedGroup?.provider_id || '';

    let model = savedModel;
    if (resolvedGroup?.models?.length > 0) {
      if (!savedModel || !resolvedGroup.models.some(m => m.value === savedModel)) {
        model = resolvedGroup.models[0].value;
      }
    }

    const selected = resolvedGroup?.models.find(m => m.value === model) || resolvedGroup?.models[0];
    return { model, provider_id: resolvedPid, model_selection_id: selected?.selectionId || selected?.value || '' };
  } catch {
    return fallback;
  }
}

export default function NewChatPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setPendingApprovalSessionId } = usePanel();
  const { t } = useTranslation();
  const { agents } = useRemoteAgents();
  const { activationStates } = useAgentActivationStates();
  const activeAgentIds = useMemo(() => {
    const s = new Set<string>();
    for (const a of agents) {
      if (a.enabled && activationStates[a.id]) s.add(a.id);
    }
    return s;
  }, [agents, activationStates]);
  const { tasks: quickTasks, loading: quickTasksLoading, refresh: refreshQuickTasks } = useQuickTasks(activeAgentIds);
  const { isElectron, openNativePicker } = useNativeFolderPicker();
  const providerVersion = useProviderVersion();
  const [messages] = useState<Message[]>([]);
  const [streamingBlocks, setStreamingBlocks] = useState<StreamingBlock[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [workingDir, setWorkingDir] = useState('');
  const [folderHighlight, setFolderHighlight] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{ message: string; description?: string } | null>(null);
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [hasProvider, setHasProvider] = useState(true); // assume true until checked
  const [mode] = useState('code');
  // Model/provider start empty — populated by the async global-default fetch.
  // This prevents the race where a user sends before the fetch completes and
  // gets the stale localStorage model instead of the configured default.
  const [modelReady, setModelReady] = useState(false);
  const [currentModel, setCurrentModel] = useState(() => {
    if (typeof window === 'undefined') return '';
    // One-time migration: clear stale model/provider from pre-0.38 installs
    if (!localStorage.getItem('zerone:migration-038')) {
      localStorage.removeItem('zerone:last-model');
      localStorage.removeItem('zerone:last-provider-id');
      localStorage.setItem('zerone:migration-038', '1');
    }
    return '';
  });
  const [currentProviderId, setCurrentProviderId] = useState(() => {
    if (typeof window === 'undefined') return '';
    if (!localStorage.getItem('zerone:migration-038')) {
      return '';
    }
    return '';
  });
  const [currentModelSelectionId, setCurrentModelSelectionId] = useState('');
  const [pendingPermission, setPendingPermission] = useState<PermissionRequestEvent | null>(null);
  const [permissionResolved, setPermissionResolved] = useState<'allow' | 'deny' | null>(null);
  const [permissionProfile, setPermissionProfile] = useState<'default' | 'relaxed' | 'full_access'>('default');
  const [createdSessionId, setCreatedSessionId] = useState<string | undefined>();
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(() => {
    // Read agent from URL query params
    const agentFromUrl = searchParams.get('agent');
    return agentFromUrl || null;
  });
  // Sync selectedAgentId when URL query param changes (e.g. clicking different agent in sidebar)
  const agentParam = searchParams.get('agent');
  useEffect(() => {
    setSelectedAgentId(agentParam || null);
  }, [agentParam]);
  const resolvedAgentId = useMemo(
    () => resolveRemoteAgentId(agents, selectedAgentId),
    [agents, selectedAgentId],
  );
  const abortControllerRef = useRef<AbortController | null>(null);
  // Effort level — lifted here so the first message includes it
  const [selectedEffort, setSelectedEffort] = useState<string | undefined>(undefined);
  // Quick tasks state
  const [showQuickTasks] = useState(true);
  const [prefillContent, setPrefillContent] = useState<string | undefined>(undefined);

  // Validate restored model/provider against actual available providers/models.
  // For NEW conversations, the global default model takes priority
  // over localStorage's last-model (which is a cross-session global memory).
  useEffect(() => {
    let cancelled = false;

    resolveDefaultModel().then(({ model, provider_id, model_selection_id }) => {
      if (cancelled) return;
      setCurrentModel(model);
      setCurrentProviderId(provider_id);
      setCurrentModelSelectionId(model_selection_id);
      setModelReady(true);
    }).catch(() => {
      if (cancelled) return;
      const savedModel = localStorage.getItem('zerone:last-model') || 'sonnet';
      const savedProvider = localStorage.getItem('zerone:last-provider-id') || '';
      setCurrentModel(savedModel);
      setCurrentProviderId(savedProvider);
      setCurrentModelSelectionId(savedModel);
      setModelReady(true);
    });

    return () => { cancelled = true; };
  }, []);

  // workingDir is only set when user explicitly picks a project folder
  useEffect(() => {
    const handler = (e: Event) => {
      const path = (e as CustomEvent).detail?.path;
      if (path) setWorkingDir(path);
    };
    window.addEventListener('project-directory-changed', handler);
    return () => {
      window.removeEventListener('project-directory-changed', handler);
    };
  }, []);

  // Load recent projects for empty state
  useEffect(() => {
    fetch('/api/setup/recent-projects')
      .then(r => r.ok ? r.json() : { projects: [] })
      .then(data => setRecentProjects(data.projects || []))
      .catch(() => { });
  }, []);

  // Check provider availability — only 'completed' counts, 'skipped' means user deferred but has no real credentials
  useEffect(() => {
    // Lock sending while we re-resolve the model/provider
    setModelReady(false);
    fetch('/api/setup')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data) {
          setHasProvider(data.provider === 'completed');
        }
      })
      .catch(() => { });

    resolveDefaultModel().then(({ model, provider_id }) => {
      setCurrentModel(model);
      setCurrentProviderId(provider_id);
      setModelReady(true);
    }).catch(() => {
      const savedProviderId = localStorage.getItem('zerone:last-provider-id');
      if (savedProviderId !== null) setCurrentProviderId(savedProviderId);
      const savedModel = localStorage.getItem('zerone:last-model');
      if (savedModel) setCurrentModel(savedModel);
      setModelReady(true);
    });
  }, [providerVersion]);

  const handleSelectFolder = useCallback(async () => {
    if (isElectron) {
      const path = await openNativePicker({ title: t('folderPicker.title') });
      if (path) {
        setWorkingDir(path);
        setFolderHighlight(false);
        localStorage.setItem('zerone:last-working-directory', path);
      }
    } else {
      setFolderPickerOpen(true);
    }
  }, [isElectron, openNativePicker, t]);

  const handleFolderPickerSelect = useCallback((path: string) => {
    setWorkingDir(path);
    setFolderHighlight(false);
    localStorage.setItem('zerone:last-working-directory', path);
    setFolderPickerOpen(false);
  }, []);

  const handleSelectProject = useCallback((path: string) => {
    setWorkingDir(path);
    setFolderHighlight(false);
    localStorage.setItem('zerone:last-working-directory', path);
  }, []);

  // Handle quick task selection - switch agent and prefill input
  const handleSelectQuickTask = useCallback((task: QuickTask) => {
    // Scenes without an explicit Agent resolve to the remote catalog default.
    setSelectedAgentId(task.agentId);
    // Set the prefill content for the input
    setPrefillContent(task.prompt);
  }, [setSelectedAgentId]);

  const stopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const handlePermissionResponse = useCallback(async (decision: 'allow' | 'allow_session' | 'deny', updatedInput?: Record<string, unknown>, denyMessage?: string) => {
    if (!pendingPermission) return;

    const body: { permissionRequestId: string; decision: { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] } | { behavior: 'deny'; message?: string } } = {
      permissionRequestId: pendingPermission.permissionRequestId,
      decision: decision === 'deny'
        ? { behavior: 'deny', message: denyMessage }
        : {
          behavior: 'allow',
          ...(updatedInput ? { updatedInput } : {}),
          ...(decision === 'allow_session' && pendingPermission.suggestions
            ? { updatedPermissions: pendingPermission.suggestions }
            : {}),
        },
    };

    setPermissionResolved(decision === 'deny' ? 'deny' : 'allow');
    setPendingApprovalSessionId('');

    try {
      await fetch('/api/chat/permission', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      // Best effort
    }

    setTimeout(() => {
      setPendingPermission(null);
      setPermissionResolved(null);
    }, 1000);
  }, [pendingPermission, setPendingApprovalSessionId]);

  const sendFirstMessage = useCallback(
    async (content: string, _files?: FileAttachment[], _userPromptAppend?: string, _displayOverride?: string) => {
      if (isStreaming) return;

      // Wait for model/provider to be resolved from the global default before allowing send
      if (!modelReady) return;



      // Require a provider before sending
      if (!hasProvider) {
        setErrorBanner({
          message: t('error.providerUnavailable'),
          description: t('chat.empty.noProvider'),
        });
        return;
      }

      setIsStreaming(true);
      setStreamingBlocks([]);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      let sessionId = '';

      try {
        // Create a new session with working directory + model/provider
        const createBody: Record<string, string> = {
          title: content.slice(0, 50),
          mode,
          permission_profile: permissionProfile,
          model: currentModel,
          provider_id: currentProviderId,
          model_selection_id: currentModelSelectionId || currentModel,
          agent_id: resolvedAgentId || '',
        };
        // Only include working_directory if user has selected one
        if (workingDir.trim()) {
          createBody.working_directory = workingDir.trim();
        }

        const createRes = await fetch('/api/chat/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(createBody),
        });

        if (!createRes.ok) {
          const errBody = await createRes.json().catch(() => ({}));
          throw new Error(errBody.error || `Failed to create session (${createRes.status})`);
        }

        const { session }: SessionResponse = await createRes.json();
        sessionId = session.id;
        setCreatedSessionId(sessionId);

        // Notify ChatListPanel to refresh immediately, pass agentId to sync agent-filtered panels
        window.dispatchEvent(new CustomEvent('session-created', { detail: { workingDirectory: workingDir.trim(), agentId: resolvedAgentId || '' } }));

        // Wait a short moment for ChatListPanel to refresh and render the new session
        await new Promise(resolve => setTimeout(resolve, 150));

        // Upload files to server first if present, then store lightweight metadata
        let pendingFiles: FileAttachment[] | undefined;
        if (_files && _files.length > 0) {
          const uploadRes = await fetch('/api/chat/files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId,
              files: _files.map(f => ({ id: f.id, name: f.name, type: f.type, data: f.data, sourcePath: f.sourcePath })),
            }),
          });
          if (uploadRes.ok) {
            const { files: persistedFiles } = await uploadRes.json();
            pendingFiles = persistedFiles.map((f: { id: string; name: string; type: string; size: number; filePath: string }) => ({
              id: f.id,
              name: f.name,
              type: f.type,
              size: f.size,
              data: '',
              filePath: f.filePath,
            }));
          }
        }

        const pendingKey = `zerone:pending-msg:${sessionId}`;
        sessionStorage.setItem(pendingKey, JSON.stringify({
          content,
          files: pendingFiles,
          userPromptAppend: _userPromptAppend || undefined,
          displayOverride: _displayOverride || undefined,
        }));
        router.push(`/chat/${sessionId}?pendingMsg=1`);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          // User stopped
          if (sessionId) {
            router.push(`/chat/${sessionId}`);
          }
        } else {
          const errMsg = error instanceof Error ? error.message : 'Unknown error';
          setErrorBanner({ message: t('error.sessionCreateFailed'), description: errMsg });
        }
      } finally {
        setIsStreaming(false);
        setStreamingBlocks([]);
        setPendingPermission(null);
        setPermissionResolved(null);
        setPendingApprovalSessionId('');
        abortControllerRef.current = null;
      }
    },
    [isStreaming, router, workingDir, mode, currentModel, currentModelSelectionId, currentProviderId, permissionProfile, resolvedAgentId, setPendingApprovalSessionId, t, hasProvider, modelReady]
  );

  return (
    <div className="flex h-full min-h-0 min-w-[320px] flex-col">
      {messages.length === 0 && !isStreaming ? (
        <ChatEmptyState
          hasDirectory={!!workingDir.trim()}
          hasProvider={hasProvider}
          onSelectFolder={handleSelectFolder}
          recentProjects={recentProjects}
          onSelectProject={handleSelectProject}
        />
      ) : (
        <MessageList
          messages={messages}
          streamingBlocks={streamingBlocks}
          isStreaming={isStreaming}
          sessionId={createdSessionId}
          onRollback={() => { }}
        />
      )}
      {errorBanner && (
        <ErrorBanner
          message={errorBanner.message}
          description={errorBanner.description}
          className="mx-4 mb-2"
          onDismiss={() => setErrorBanner(null)}
          actions={[
            { label: t('error.retry'), onClick: () => setErrorBanner(null) },
          ]}
        />
      )}
      <PermissionPrompt
        pendingPermission={pendingPermission}
        permissionResolved={permissionResolved}
        onPermissionResponse={handlePermissionResponse}
        toolUses={streamingBlocks.filter(b => b.type === 'tool_use' && !b.isPending).map(b => ({
          id: b.toolId!,
          name: b.toolName!,
          input: JSON.parse(b.content),
        }))}
      />

      <MessageInput
        onSend={sendFirstMessage}
        onStop={stopStreaming}
        disabled={!modelReady}
        isStreaming={isStreaming}
        modelName={currentModel}
        modelSelectionId={currentModelSelectionId}
        onModelChange={setCurrentModel}
        providerId={currentProviderId}
        onProviderModelChange={(pid, model, selectionId) => {
          setCurrentProviderId(pid);
          setCurrentModel(model);
          setCurrentModelSelectionId(selectionId);
          localStorage.setItem('zerone:last-provider-id', pid);
          localStorage.setItem('zerone:last-model', model);
        }}
        agentId={resolvedAgentId ?? undefined}
        onAgentChange={setSelectedAgentId}
        workingDirectory={workingDir}
        onOpenFolder={handleSelectFolder}
        highlightFolder={folderHighlight}
        effort={selectedEffort}
        onEffortChange={setSelectedEffort}
        permissionProfile={permissionProfile}
        onPermissionChange={setPermissionProfile}
        prefill={prefillContent}
        messages={messages}
        onRollback={() => {}}
      />
      
      {/* Quick tasks section - reserve space to avoid layout shift */}
      {messages.length === 0 && !isStreaming && showQuickTasks && (
        <div className="px-8 pb-2 min-h-[200px]">
          {!quickTasksLoading && (
            <QuickTasksSection
              tasks={quickTasks}
              onSelectTask={handleSelectQuickTask}
              onRefresh={refreshQuickTasks}
            />
          )}
        </div>
      )}
      
      {/* AI Disclaimer - always visible on newchat page */}
      {messages.length === 0 && !isStreaming && (
        <>
          <div className="h-[10vh]" />
          <p className="text-center text-xs text-muted-foreground py-1 pb-4">
            {t('messageInput.aiDisclaimer')}
          </p>
        </>
      )}
      
      <FolderPicker
        open={folderPickerOpen}
        onOpenChange={setFolderPickerOpen}
        onSelect={handleFolderPickerSelect}
      />
    </div>
  );
}
