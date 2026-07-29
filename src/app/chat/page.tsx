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
import { bootstrapDefaultProvider } from '@/lib/provider-catalog-client';

export default function NewChatPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setPendingApprovalSessionId, setWorkingDirectory } = usePanel();
  const { t } = useTranslation();
  const { agents } = useRemoteAgents();
  const { activationStates, loading: activationStatesLoading } = useAgentActivationStates();
  const activeAgentIds = useMemo(() => {
    // Do not hide scenes while the activation-state request is still in flight.
    if (activationStatesLoading) return undefined;
    const s = new Set<string>();
    for (const a of agents) {
      if (a.enabled && activationStates[a.id]) s.add(a.id);
    }
    return s;
  }, [agents, activationStates, activationStatesLoading]);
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
  // Keep scenes hidden until the installation guidance confirms it has nothing to show.
  const [isEnvironmentSetupVisible, setIsEnvironmentSetupVisible] = useState(true);
  const [prefillContent, setPrefillContent] = useState<string | undefined>(undefined);

  // workingDir is only set when user explicitly picks a project folder
  useEffect(() => {
    const handler = (e: Event) => {
      const path = (e as CustomEvent).detail?.path;
      if (path) {
        setWorkingDir(path);
        setWorkingDirectory(path);
      }
    };
    window.addEventListener('project-directory-changed', handler);
    return () => {
      window.removeEventListener('project-directory-changed', handler);
    };
  }, [setWorkingDirectory]);

  // Load recent projects for empty state
  useEffect(() => {
    fetch('/api/setup/recent-projects')
      .then(r => r.ok ? r.json() : { projects: [] })
      .then(data => setRecentProjects(data.projects || []))
      .catch(() => { });
  }, []);

  // Synchronize the catalog before resolving model/provider state so first-run
  // send readiness cannot observe the database before its builtin provider exists.
  useEffect(() => {
    let cancelled = false;
    setModelReady(false);
    bootstrapDefaultProvider().then(({ model, provider_id, model_selection_id }) => {
      if (cancelled) return;
      setCurrentModel(model);
      setCurrentProviderId(provider_id);
      setCurrentModelSelectionId(model_selection_id);
      setHasProvider(Boolean(provider_id && model));
      setModelReady(true);
    });

    return () => { cancelled = true; };
  }, [providerVersion]);

  const handleSelectFolder = useCallback(async () => {
    if (isElectron) {
      const path = await openNativePicker({ title: t('folderPicker.title') });
      if (path) {
        setWorkingDir(path);
        setWorkingDirectory(path);
        setFolderHighlight(false);
        localStorage.setItem('zerone:last-working-directory', path);
      }
    } else {
      setFolderPickerOpen(true);
    }
  }, [isElectron, openNativePicker, setWorkingDirectory, t]);

  const handleFolderPickerSelect = useCallback((path: string) => {
    setWorkingDir(path);
    setWorkingDirectory(path);
    setFolderHighlight(false);
    localStorage.setItem('zerone:last-working-directory', path);
    setFolderPickerOpen(false);
  }, [setWorkingDirectory]);

  const handleSelectProject = useCallback((path: string) => {
    setWorkingDir(path);
    setWorkingDirectory(path);
    setFolderHighlight(false);
    localStorage.setItem('zerone:last-working-directory', path);
  }, [setWorkingDirectory]);

  // Handle quick task selection - switch agent and prefill input
  const handleSelectQuickTask = useCallback((task: QuickTask) => {
    // Scenes without an explicit Agent resolve to the remote catalog default.
    setSelectedAgentId(task.agentId);
    // Set the prefill content for the input
    setPrefillContent(task.prompt);
  }, [setSelectedAgentId]);

  const handleInstallTool = useCallback((prompt: string) => {
    setSelectedAgentId('general');
    window.dispatchEvent(new CustomEvent('restore-input', { detail: prompt }));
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
          effort: selectedEffort || '',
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
    [isStreaming, router, workingDir, mode, currentModel, currentModelSelectionId, currentProviderId, selectedEffort, permissionProfile, resolvedAgentId, setPendingApprovalSessionId, t, hasProvider, modelReady]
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
          onInstallTool={handleInstallTool}
          onEnvironmentSetupVisibilityChange={setIsEnvironmentSetupVisible}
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

      {/* Keep quick tasks above the composer so the input aligns with session chat pages. */}
      {messages.length === 0 && !isStreaming && !isEnvironmentSetupVisible && showQuickTasks && (quickTasksLoading || quickTasks.length > 0) && (
        <div className="relative z-10 mx-auto w-full max-w-5xl -translate-y-40 px-8 pb-2 min-h-[200px]">
          {!quickTasksLoading && (
            <QuickTasksSection
              tasks={quickTasks}
              onSelectTask={handleSelectQuickTask}
              onRefresh={refreshQuickTasks}
            />
          )}
        </div>
      )}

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

      {messages.length === 0 && !isStreaming && (
        <p className="text-center text-xs text-muted-foreground pt-0 pb-2 shrink-0">
          {t('messageInput.aiDisclaimer')}
        </p>
      )}
      
      <FolderPicker
        open={folderPickerOpen}
        onOpenChange={setFolderPickerOpen}
        onSelect={handleFolderPickerSelect}
      />
    </div>
  );
}
