import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { streamChat } from '../../agent-client';
import {
  addMessage,
  getMessages,
  acquireSessionLock,
  renewSessionLock,
  releaseSessionLock,
  setSessionRuntimeStatus,
  updateSessionProvider,
  updateSessionProviderId,
  getSession,
  getSetting,
} from '../../db';
import { resolveProvider as resolveProviderUnified } from '../../provider-resolver';
import { consumeStream } from './consume-stream';
import type { ConversationResult, ProcessMessageOptions } from './types';

function resolveWorkingDirectory(...candidates: (string | undefined | null)[]): string {
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return os.homedir();
}

export async function processMessage(options: ProcessMessageOptions): Promise<ConversationResult> {
  const { binding, text, callbacks, abortSignal, files } = options;
  const sessionId = binding.yioneSessionId;

  const lockId = crypto.randomBytes(8).toString('hex');
  const lockAcquired = acquireSessionLock(sessionId, lockId, `bridge-${binding.channelType}`, 600);
  if (!lockAcquired) {
    return {
      responseText: '',
      hasError: true,
      errorMessage: 'Session is busy processing another request',
      permissionRequests: [],
      sdkSessionId: null,
    };
  }

  setSessionRuntimeStatus(sessionId, 'running');

  const renewalInterval = setInterval(() => {
    try { renewSessionLock(sessionId, lockId, 600); } catch { /* best effort */ }
  }, 60_000);

  try {
    const session = getSession(sessionId);

    let savedContent = text;
    if (files && files.length > 0) {
      const workDir = binding.workingDirectory || session?.working_directory || session?.workspace_directory || '';
      if (workDir) {
        try {
          const uploadDir = path.join(workDir, '.yione-uploads');
          if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
          }
          const fileMeta = files.map((f) => {
            const safeName = path.basename(f.name).replace(/[^a-zA-Z0-9._-]/g, '_');
            const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
            const buffer = Buffer.from(f.data, 'base64');
            fs.writeFileSync(filePath, buffer);
            f.filePath = filePath;
            return { id: f.id, name: f.name, type: f.type, size: buffer.length, filePath };
          });
          savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${text}`;
        } catch (err) {
          console.warn('[conversation-engine] Failed to persist file attachments:', err instanceof Error ? err.message : err);
          savedContent = `[${files.length} image(s) attached] ${text}`;
        }
      } else {
        savedContent = `[${files.length} image(s) attached] ${text}`;
      }
    }
    addMessage(sessionId, 'user', savedContent);

    const resolved = resolveProviderUnified({
      sessionProviderId: session?.provider_id || undefined,
      model: binding.model || undefined,
      sessionModel: session?.model || undefined,
    });
    const resolvedProvider = resolved.provider;

    const providerName = resolvedProvider?.name || '';
    if (providerName && providerName !== (session?.provider_name || '')) {
      updateSessionProvider(sessionId, providerName);
    }
    const actualProviderId = resolvedProvider?.id || '';
    if (actualProviderId && actualProviderId !== (session?.provider_id || '')) {
      updateSessionProviderId(sessionId, actualProviderId);
    }

    const effectiveModel = resolved.model || binding.model || session?.model || getSetting('default_model') || undefined;

    let permissionMode: string;
    switch (binding.mode) {
      case 'plan': permissionMode = 'plan'; break;
      case 'ask': permissionMode = 'default'; break;
      default: permissionMode = 'acceptEdits'; break;
    }

    const bypassPermissions = session?.permission_profile === 'full_access';

    const { messages: recentMsgs } = getMessages(sessionId, { limit: 50 });
    const historyMsgs = recentMsgs.slice(0, -1).map(m => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));

    const abortController = new AbortController();
    if (abortSignal) {
      if (abortSignal.aborted) {
        abortController.abort();
      } else {
        abortSignal.addEventListener('abort', () => abortController.abort(), { once: true });
      }
    }

    const effectiveCwd = resolveWorkingDirectory(
      binding.workingDirectory,
      session?.working_directory,
      getSetting('bridge_default_work_dir'),
    );

    const originalCwd = binding.workingDirectory || session?.working_directory;
    const cwdChanged = originalCwd && effectiveCwd !== originalCwd;
    const effectiveSdkSessionId = cwdChanged ? undefined : (binding.sdkSessionId || undefined);

    if (cwdChanged) {
      console.log(`[conversation-engine] CWD changed from "${originalCwd}" to "${effectiveCwd}", clearing sdkSessionId`);
    }

    const stream = streamChat({
      prompt: text,
      sessionId,
      sdkSessionId: effectiveSdkSessionId,
      model: effectiveModel,
      appendSystemPrompt: (() => {
        let prompt = session?.system_prompt || '';
        const extraDirs = session?.extra_directories;
        if (Array.isArray(extraDirs) && extraDirs.length > 0) {
          const dirsList = extraDirs.map((d: string) => `- ${d}`).join('\n');
          prompt += `\n\nAdditional working directories (accessible alongside the primary working directory):\n${dirsList}`;
        }
        return prompt || undefined;
      })(),
      workingDirectory: effectiveCwd,
      abortController,
      permissionMode,
      provider: resolvedProvider,
      sessionProviderId: session?.provider_id || undefined,
      conversationHistory: historyMsgs,
      files,
      bypassPermissions,
      getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
      agent: session?.agent_id || undefined,
      agentId: session?.agent_id || undefined,
      onRuntimeStatusChange: (status: string) => {
        try { setSessionRuntimeStatus(sessionId, status); } catch { /* best effort */ }
      },
    });

    return await consumeStream({ stream, sessionId, callbacks });
  } finally {
    clearInterval(renewalInterval);
    releaseSessionLock(sessionId, lockId);
    setSessionRuntimeStatus(sessionId, 'idle');
  }
}
